import assert from "node:assert/strict";

import { afterEach, beforeEach, describe, test } from "vitest";

import { pruneOldest } from "../../events/retention/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";

import { createTerminal } from "./create.js";
import {
  listTerminalEvents,
  listTerminals,
  showTerminal,
} from "./record/index.js";
import { terminalCreateRequestDigest } from "./request-digest.js";

const recordedAt = "2026-08-11T18:00:00.000Z";
const actorId = "actor_local_user";
const parameters = {
  commandId: "command_terminal_01",
  expectedRevision: "0",
  workspaceId: "workspace_01",
} as const;

/** A cutoff after every event the test records. */
const everythingExpiredMs = Date.parse("2100-01-01T00:00:00.000Z");

describe("durable terminal contract", () => {
  let database = makeSessionTestDatabase();

  beforeEach(() => {
    database = makeSessionTestDatabase();
  });

  afterEach(() => {
    database.close();
  });

  test("persists a typed containment rejection before cursor replay", () => {
    const requestDigest = terminalCreateRequestDigest(parameters);
    const created = createTerminal(
      database,
      { actorId, parameters, platform: "darwin", requestDigest },
      recordedAt,
    );

    assert.equal(created.accepted, false);
    assert.equal(created.delivery, "new");
    assert.equal(
      created.terminal.unavailability.code,
      "terminal_containment_unsupported",
    );
    assert.equal(created.terminal.chunkHead, "0");
    assert.equal(created.receipt.aggregateRevision, "1");
    assert.equal(created.receipt.target.type, "terminal");

    const shown = showTerminal(database, created.terminal.id);
    assert.deepEqual(shown.terminal, created.terminal);
    assert.deepEqual(
      listTerminals(database, {
        afterCursor: "0",
        limit: 1,
        workspaceId: parameters.workspaceId,
      }).items,
      [created.terminal],
    );

    const events = listTerminalEvents(database, {
      afterTerminalCursor: "0",
      limit: 1,
      terminalId: created.terminal.id,
    });
    const firstEvent = events.items[0];
    if (
      firstEvent === undefined ||
      !("eventType" in firstEvent) ||
      firstEvent.eventType !== "terminal.create.rejected"
    ) {
      assert.fail("Expected the unavailable Terminal rejection event.");
    }
    assert.equal(events.headTerminalCursor, "1");
    assert.equal(firstEvent.eventType, "terminal.create.rejected");
    assert.equal(firstEvent.payload.code, "terminal_containment_unsupported");
  });

  test("marks a pruned terminal history only when the cursor sits before the hole", () => {
    const requestDigest = terminalCreateRequestDigest(parameters);
    const { terminal } = createTerminal(
      database,
      { actorId, parameters, platform: "darwin", requestDigest },
      recordedAt,
    );
    const list = (afterTerminalCursor: string) =>
      listTerminalEvents(database, {
        afterTerminalCursor,
        limit: 1,
        terminalId: terminal.id,
      });
    assert.equal("oldestRetainedCursor" in list("0"), false);

    pruneOldest(database, {
      cutoffMs: everythingExpiredMs,
      limit: 1000,
      maxBytes: Number.MAX_SAFE_INTEGER,
    });

    assert.deepEqual(list("0").items, []);
    assert.equal(list("0").oldestRetainedCursor, "2");
    assert.equal("oldestRetainedCursor" in list("1"), false);
  });

  test("replays duplicates and distinguishes unsupported Windows", () => {
    const requestDigest = terminalCreateRequestDigest(parameters);
    const first = createTerminal(
      database,
      { actorId, parameters, platform: "win32", requestDigest },
      recordedAt,
    );
    const duplicate = createTerminal(
      database,
      { actorId, parameters, platform: "win32", requestDigest },
      recordedAt,
    );

    assert.equal(first.terminal.unavailability.code, "platform_unsupported");
    assert.equal(duplicate.delivery, "duplicate");
    assert.equal(duplicate.terminal.id, first.terminal.id);
    assert.equal(duplicate.receipt.receiptId, first.receipt.receiptId);
  });

  test("rejects event cursors ahead of the durable head", () => {
    const requestDigest = terminalCreateRequestDigest(parameters);
    const created = createTerminal(
      database,
      { actorId, parameters, platform: "linux", requestDigest },
      recordedAt,
    );

    assert.throws(
      () =>
        listTerminalEvents(database, {
          afterTerminalCursor: "2",
          limit: 1,
          terminalId: created.terminal.id,
        }),
      makeNodeRuntimeError(
        "storage_conflict",
        "The terminal event cursor is ahead of the durable terminal head.",
      ),
    );
  });

  test("rejects a terminal event that drifts from its durable record", () => {
    const requestDigest = terminalCreateRequestDigest(parameters);
    const created = createTerminal(
      database,
      { actorId, parameters, platform: "darwin", requestDigest },
      recordedAt,
    );
    database
      .prepare(
        `UPDATE domain_events SET payload_json = json_set(
          payload_json, '$.workspaceRevision', '999'
        ) WHERE aggregate_type = 'terminal' AND aggregate_id = ?`,
      )
      .run(created.terminal.id);

    assert.throws(
      () =>
        listTerminalEvents(database, {
          afterTerminalCursor: "0",
          limit: 1,
          terminalId: created.terminal.id,
        }),
      makeNodeRuntimeError(
        "storage_corrupt",
        "The persisted terminal event does not match its terminal record.",
      ),
    );
  });

  test("rejects impossible platform and unavailability pairs in storage", () => {
    const requestDigest = terminalCreateRequestDigest(parameters);
    const created = createTerminal(
      database,
      { actorId, parameters, platform: "darwin", requestDigest },
      recordedAt,
    );

    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminals SET unavailability_code = 'platform_unsupported'
           WHERE terminal_id = ?`,
        )
        .run(created.terminal.id),
    );
    const shown = showTerminal(database, created.terminal.id).terminal;
    if (shown.state !== "unavailable") {
      assert.fail("Expected an unavailable Terminal projection.");
    }
    assert.equal(shown.unavailability.code, "terminal_containment_unsupported");

    const windowsParameters = {
      ...parameters,
      commandId: "command_terminal_windows_01",
    };
    const windows = createTerminal(
      database,
      {
        actorId,
        parameters: windowsParameters,
        platform: "win32",
        requestDigest: terminalCreateRequestDigest(windowsParameters),
      },
      recordedAt,
    );
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminals
           SET unavailability_code = 'terminal_containment_unsupported'
           WHERE terminal_id = ?`,
        )
        .run(windows.terminal.id),
    );
    const shownWindows = showTerminal(database, windows.terminal.id).terminal;
    if (shownWindows.state !== "unavailable") {
      assert.fail("Expected an unavailable Windows Terminal projection.");
    }
    assert.equal(shownWindows.unavailability.code, "platform_unsupported");

    database.exec("PRAGMA ignore_check_constraints = ON");
    database
      .prepare(
        `UPDATE terminals SET unavailability_code = 'platform_unsupported'
         WHERE terminal_id = ?`,
      )
      .run(created.terminal.id);

    assert.throws(
      () => showTerminal(database, created.terminal.id),
      makeNodeRuntimeError(
        "storage_corrupt",
        "The persisted terminal record is invalid.",
      ),
    );
  });

  test("rejects an event with an impossible platform and reason pair", () => {
    const requestDigest = terminalCreateRequestDigest(parameters);
    const created = createTerminal(
      database,
      { actorId, parameters, platform: "darwin", requestDigest },
      recordedAt,
    );
    database
      .prepare(
        `UPDATE domain_events SET payload_json = json_set(
          payload_json, '$.code', 'platform_unsupported'
        ) WHERE aggregate_type = 'terminal' AND aggregate_id = ?`,
      )
      .run(created.terminal.id);

    assert.throws(
      () =>
        listTerminalEvents(database, {
          afterTerminalCursor: "0",
          limit: 1,
          terminalId: created.terminal.id,
        }),
      makeNodeRuntimeError(
        "storage_corrupt",
        "The persisted terminal event is invalid.",
      ),
    );
  });
});
