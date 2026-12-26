import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, test } from "vitest";

import { NodeRuntimeError } from "../runtime/errors/index.js";
import {
  createTerminal,
  terminalCreateRequestDigest,
} from "../terminal/storage/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";

import {
  acknowledgeOrchestrationDelivery,
  checkOrchestrationInbox,
} from "./inbox/index.js";
import { createOrchestrationRun } from "./run-create/index.js";

const actorId = "actor_local_user";
const recordedAt = "2026-08-11T20:00:00.000Z";
const holdId = `hold_${"e".repeat(32)}`;
const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

describe("orchestration Run commands", () => {
  let database: DatabaseSync;
  let terminalId = "";

  beforeEach(() => {
    database = makeSessionTestDatabase();
    const parameters = {
      commandId: "command_terminal_hold",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    terminalId = createTerminal(
      database,
      {
        actorId,
        parameters,
        platform: "darwin",
        requestDigest: terminalCreateRequestDigest(parameters),
      },
      recordedAt,
    ).terminal.id;
  });

  afterEach(() => {
    database.close();
  });

  const createRun = (commandId: string) => {
    const parameters = {
      commandId,
      expectedRevision: "0" as const,
      graph: {
        dispatchTaskKey: "leaf",
        rootTaskKey: "root",
        tasks: [
          { clientKey: "root", dependsOn: ["leaf"], objective: "root" },
          { clientKey: "leaf", dependsOn: [], objective: "leaf" },
        ],
      },
      terminalId,
      workspaceId: "workspace_01",
    };
    return createOrchestrationRun(
      database,
      {
        actorId,
        parameters,
        requestDigest: digest(parameters),
      },
      recordedAt,
    );
  };

  test("rejects a Run dispatch on a held Project and admits it after release", () => {
    database.exec(`
      INSERT INTO holds(hold_id, reason, running, state, revision, created_at, updated_at)
      VALUES ('${holdId}', 'Drill', 'keep', 'active', 1, '${recordedAt}', '${recordedAt}');
      INSERT INTO hold_targets(hold_id, target_kind, target_id, position)
      VALUES ('${holdId}', 'project', 'project_01', 0);
    `);
    assert.throws(
      () => createRun("command_run_held"),
      (error: unknown) =>
        error instanceof NodeRuntimeError &&
        error.code === "held" &&
        error.message.includes(holdId),
    );
    assert.deepEqual(
      {
        ...database
          .prepare("SELECT count(*) AS value FROM orchestration_runs")
          .get(),
      },
      { value: 0 },
    );
    database.exec(
      `UPDATE holds SET state = 'released', revision = 2 WHERE hold_id = '${holdId}'`,
    );
    assert.equal(createRun("command_run_released").delivery, "new");
  });

  test("keeps the store's error when SQLite already ended an acknowledgement replay's receipt write", () => {
    const created = createRun("command_run_ack");
    const owner = {
      id: created.aggregate.dispatch.id,
      kind: "dispatch" as const,
    };
    const inbox = checkOrchestrationInbox(
      database,
      { coordinatorEpoch: 1, limit: 8, owner, runId: created.aggregate.run.id },
      recordedAt,
    );
    const first = {
      commandId: "command_ack_01",
      coordinatorEpoch: 1 as const,
      deliveryId: created.initialDelivery.id,
      expectedMailboxRevision: inbox.mailbox.revision,
      owner,
      runId: created.aggregate.run.id,
    };
    const acknowledged = acknowledgeOrchestrationDelivery(
      database,
      { actorId, parameters: first, requestDigest: digest(first) },
      recordedAt,
    );
    // The repeat carries a new command ID, so it writes its own receipt.
    const replay = {
      ...first,
      commandId: "command_ack_02",
      expectedMailboxRevision: acknowledged.mailbox.revision,
    };
    // A failure SQLite answers by rolling the whole transaction back, as on a full disk.
    database.exec(`CREATE TRIGGER receipt_fails BEFORE INSERT ON command_receipts
      BEGIN SELECT RAISE(ROLLBACK, 'database or disk is full'); END`);

    assert.throws(
      () =>
        acknowledgeOrchestrationDelivery(
          database,
          { actorId, parameters: replay, requestDigest: digest(replay) },
          recordedAt,
        ),
      /database or disk is full/u,
    );
    assert.equal(database.isTransaction, false);
    assert.equal(database.isOpen, true);
  });
});
