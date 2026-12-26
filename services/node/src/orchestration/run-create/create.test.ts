import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  MAX_ORCHESTRATION_DELIVERIES_PER_MAILBOX,
  type OrchestrationRunCreateParameters,
  type OrchestrationTaskInput,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, test } from "vitest";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import {
  createTerminal,
  terminalCreateRequestDigest,
} from "../../terminal/storage/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
} from "../../testing/database/index.js";
import { openOrchestrationQuestion } from "../index.js";
import { showOrchestrationRun } from "../inspection/index.js";
import {
  actorId,
  attachFixtureLiveSidecar,
  createFixtureRun,
  createFixtureTerminal,
  createRunParameters,
  digest,
  recordedAt,
  task,
} from "../testing/orchestration-fixture.js";

import { createOrchestrationRun } from "./create.js";

describe("local-v1 orchestration storage", () => {
  let database = makeSessionTestDatabase();
  let terminalId = "";

  beforeEach(() => {
    database = makeSessionTestDatabase();
    terminalId = createFixtureTerminal(database);
  });

  afterEach(() => {
    database.close();
  });

  const createParameters = (
    commandId: string,
    tasks?: readonly OrchestrationTaskInput[],
  ): OrchestrationRunCreateParameters =>
    createRunParameters(terminalId, commandId, tasks);

  const createRun = (commandId = "command_run_01") =>
    createFixtureRun(database, terminalId, commandId);

  const attachLiveSidecar = (
    targetTerminalId: string,
    deletedAt?: string,
  ): void => {
    attachFixtureLiveSidecar(database, targetTerminalId, deletedAt);
  };

  test("refuses a new Run for an archived Project and replays existing Runs", () => {
    const existing = createRun();
    database.exec(
      "UPDATE projects SET archived_at = updated_at WHERE project_id = 'project_01'",
    );
    assert.throws(() => createRun("command_archived_run"), {
      code: "storage_conflict",
      message: /Project is archived/u,
    });
    assert.equal(createRun().receipt.receiptId, existing.receipt.receiptId);
    database.exec(
      "UPDATE projects SET archived_at = NULL WHERE project_id = 'project_01'",
    );
    assert.equal(createRun("command_archived_run").delivery, "new");
  });

  test("keeps live and tombstoned live Terminal identities permanently ineligible for orchestration", () => {
    attachLiveSidecar(terminalId);
    const liveParameters = createParameters("command_run_live_terminal");
    assert.throws(() =>
      createOrchestrationRun(
        database,
        {
          actorId,
          parameters: liveParameters,
          requestDigest: digest(liveParameters),
        },
        recordedAt,
      ),
    );
    const claimed = database
      .prepare(
        "SELECT count(*) AS count FROM orchestration_runs WHERE terminal_id = ?",
      )
      .get(terminalId) as { readonly count: number };
    assert.equal(claimed.count, 0);

    database
      .prepare(
        `UPDATE terminal_live_sessions
         SET deleted_at = ?, updated_at = ?
         WHERE terminal_id = ?`,
      )
      .run(recordedAt, recordedAt, terminalId);
    const tombstonedParameters = createParameters(
      "command_run_deleted_live_terminal",
    );
    assert.throws(() =>
      createOrchestrationRun(
        database,
        {
          actorId,
          parameters: tombstonedParameters,
          requestDigest: digest(tombstonedParameters),
        },
        recordedAt,
      ),
    );
    assert.throws(() =>
      database
        .prepare(
          "UPDATE terminal_live_sessions SET terminal_id = 'terminal_recycled' WHERE terminal_id = ?",
        )
        .run(terminalId),
    );
    assert.throws(() =>
      database
        .prepare("DELETE FROM terminal_live_sessions WHERE terminal_id = ?")
        .run(terminalId),
    );
  });

  test("rejects adding or cross-wiring a live sidecar after orchestration has claimed a Terminal", () => {
    const created = createRun("command_run_legacy_terminal");
    assert.throws(() => {
      attachLiveSidecar(terminalId);
    });

    const otherTerminalParameters = {
      commandId: "command_terminal_live_other",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const otherTerminalId = createTerminal(
      database,
      {
        actorId,
        parameters: otherTerminalParameters,
        platform: "darwin",
        requestDigest: terminalCreateRequestDigest(otherTerminalParameters),
      },
      recordedAt,
    ).terminal.id;
    attachLiveSidecar(otherTerminalId);
    assert.throws(() =>
      database
        .prepare(
          "UPDATE orchestration_runs SET terminal_id = ? WHERE run_id = ?",
        )
        .run(otherTerminalId, created.aggregate.run.id),
    );
  });

  test("projects duplicate-objective DAG identity and ordered dependencies across restart", () => {
    const directory = mkdtempSync(join(tmpdir(), "maia-orchestration-"));
    const databasePath = join(directory, "node.sqlite");
    let fileDatabase = new DatabaseSync(databasePath);
    try {
      configureDatabase(fileDatabase);
      applyMigrations(fileDatabase, LATEST_SCHEMA_VERSION, recordedAt);
      seedSessionTestWorkspace(fileDatabase, {
        projectId: "project_restart",
        revision: 1n,
        workspaceId: "workspace_restart",
      });
      const terminalParameters = {
        commandId: "command_terminal_restart",
        expectedRevision: "0",
        workspaceId: "workspace_restart",
      } as const;
      const persistedTerminalId = createTerminal(
        fileDatabase,
        {
          actorId,
          parameters: terminalParameters,
          platform: "darwin",
          requestDigest: terminalCreateRequestDigest(terminalParameters),
        },
        recordedAt,
      ).terminal.id;
      const parameters: OrchestrationRunCreateParameters = {
        commandId: "command_run_restart",
        expectedRevision: "0",
        graph: {
          dispatchTaskKey: "left",
          rootTaskKey: "root",
          tasks: [
            task("root", ["left", "right"], "coordinate"),
            task("left", [], "same objective"),
            task("right", [], "same objective"),
          ],
        },
        terminalId: persistedTerminalId,
        workspaceId: "workspace_restart",
      };
      const created = createOrchestrationRun(
        fileDatabase,
        { actorId, parameters, requestDigest: digest(parameters) },
        recordedAt,
      );
      const createdByKey = new Map(
        created.aggregate.tasks.map((item) => [item.clientKey, item]),
      );
      const createdRoot = createdByKey.get("root");
      const createdLeft = createdByKey.get("left");
      const createdRight = createdByKey.get("right");
      assert.ok(createdRoot && createdLeft && createdRight);
      assert.equal(createdLeft.objective, createdRight.objective);
      assert.deepEqual(createdRoot.dependencyTaskIds, [
        createdLeft.id,
        createdRight.id,
      ]);

      fileDatabase.close();
      fileDatabase = new DatabaseSync(databasePath);
      configureDatabase(fileDatabase);
      const restarted = showOrchestrationRun(
        fileDatabase,
        created.aggregate.run.id,
      );
      assert.deepEqual(restarted.aggregate.tasks, created.aggregate.tasks);
    } finally {
      fileDatabase.close();
      rmSync(directory, { recursive: true });
    }
  });

  test("defends semantic and aggregate byte admission on the direct storage path before writes", () => {
    const cyclic = createParameters("command_run_cycle", [
      task("root", ["leaf"]),
      task("leaf", ["root"]),
    ]);
    assert.throws(() =>
      createOrchestrationRun(
        database,
        { actorId, parameters: cyclic, requestDigest: digest(cyclic) },
        recordedAt,
      ),
    );
    const oversizedTasks = [
      task(
        "root",
        Array.from({ length: 8 }, (_, index) => `t${String(index + 1)}`),
        "x".repeat(4096),
      ),
      ...Array.from({ length: 8 }, (_, index) =>
        task(`t${String(index + 1)}`, [], "x".repeat(4096)),
      ),
    ];
    const oversized = {
      ...createParameters("command_run_oversized", oversizedTasks),
      graph: {
        dispatchTaskKey: "t8",
        rootTaskKey: "root",
        tasks: oversizedTasks,
      },
    };
    assert.throws(() =>
      createOrchestrationRun(
        database,
        { actorId, parameters: oversized, requestDigest: digest(oversized) },
        recordedAt,
      ),
    );
    const count = database
      .prepare("SELECT count(*) AS value FROM orchestration_runs")
      .get() as { readonly value: number };
    assert.equal(count.value, 0);
  });

  test("rolls back lifecycle and durable writes when a Mailbox record quota is saturated", () => {
    const created = createRun("command_run_mailbox_saturation");
    const runMailbox = created.aggregate.mailboxes.find(
      (mailbox) => mailbox.owner.kind === "run",
    );
    assert.ok(runMailbox);
    database
      .prepare(
        "UPDATE orchestration_mailboxes SET delivery_count = ? WHERE mailbox_id = ?",
      )
      .run(MAX_ORCHESTRATION_DELIVERIES_PER_MAILBOX, runMailbox.id);
    const before = database
      .prepare(
        `SELECT
          (SELECT count(*) FROM orchestration_questions WHERE run_id = ?) AS questions,
          (SELECT count(*) FROM orchestration_messages WHERE run_id = ?) AS messages,
          (SELECT count(*) FROM orchestration_deliveries d
             JOIN orchestration_mailboxes m ON m.mailbox_id = d.mailbox_id
             WHERE m.run_id = ?) AS deliveries,
          (SELECT count(*) FROM command_receipts WHERE command_id = ?) AS receipts`,
      )
      .get(
        created.aggregate.run.id,
        created.aggregate.run.id,
        created.aggregate.run.id,
        "command_question_mailbox_saturated",
      );
    const parameters = {
      body: "This write must roll back",
      commandId: "command_question_mailbox_saturated",
      coordinatorEpoch: 1 as const,
      dispatchId: created.aggregate.dispatch.id,
      expectedDispatchRevision: created.aggregate.dispatch.revision,
      expectedRunRevision: created.aggregate.run.revision,
      runId: created.aggregate.run.id,
      subject: "Saturated",
    };
    assert.throws(
      () =>
        openOrchestrationQuestion(
          database,
          { actorId, parameters, requestDigest: digest(parameters) },
          recordedAt,
        ),
      (error) =>
        error instanceof NodeRuntimeError && error.code === "mailbox_saturated",
    );
    const after = database
      .prepare(
        `SELECT
          (SELECT count(*) FROM orchestration_questions WHERE run_id = ?) AS questions,
          (SELECT count(*) FROM orchestration_messages WHERE run_id = ?) AS messages,
          (SELECT count(*) FROM orchestration_deliveries d
             JOIN orchestration_mailboxes m ON m.mailbox_id = d.mailbox_id
             WHERE m.run_id = ?) AS deliveries,
          (SELECT count(*) FROM command_receipts WHERE command_id = ?) AS receipts`,
      )
      .get(
        created.aggregate.run.id,
        created.aggregate.run.id,
        created.aggregate.run.id,
        parameters.commandId,
      );
    assert.deepEqual(after, before);
    const restored = showOrchestrationRun(database, created.aggregate.run.id);
    assert.equal(restored.aggregate.run.state, "active");
    assert.equal(restored.aggregate.dispatch.state, "active");
    assert.equal(restored.aggregate.question, undefined);
  });
});
