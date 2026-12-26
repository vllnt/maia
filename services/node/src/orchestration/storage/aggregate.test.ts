import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, test } from "vitest";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import { MAX_SIGNED_SQLITE_INTEGER } from "../../storage/journal/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";
import { openOrchestrationQuestion } from "../index.js";
import { showOrchestrationRun } from "../inspection/index.js";
import type { createOrchestrationRun } from "../run-create/index.js";
import {
  actorId,
  createFixtureRun,
  createFixtureTerminal,
  digest,
  recordedAt,
  saturatedOrchestrationError,
  scopedWriteCounts,
} from "../testing/orchestration-fixture.js";

type CreatedOrchestrationRun = ReturnType<typeof createOrchestrationRun>;
type OrchestrationRevisionFamily = "attempt" | "dispatch" | "run" | "task";

const saturateOrchestrationRevision = (
  database: DatabaseSync,
  created: CreatedOrchestrationRun,
  input: {
    readonly family: OrchestrationRevisionFamily;
    readonly revision: bigint;
  },
): void => {
  const aggregate = created.aggregate;
  switch (input.family) {
    case "attempt":
      database
        .prepare(
          "UPDATE orchestration_attempts SET revision = ? WHERE attempt_id = ?",
        )
        .run(input.revision, aggregate.attempt.id);
      return;
    case "dispatch":
      database
        .prepare(
          "UPDATE orchestration_dispatches SET revision = ? WHERE dispatch_id = ?",
        )
        .run(input.revision, aggregate.dispatch.id);
      return;
    case "run":
      database
        .prepare("UPDATE orchestration_runs SET revision = ? WHERE run_id = ?")
        .run(input.revision, aggregate.run.id);
      database
        .prepare(
          `UPDATE aggregate_revisions SET revision = ?
           WHERE aggregate_type = 'orchestration-run' AND aggregate_id = ?`,
        )
        .run(input.revision, aggregate.run.id);
      return;
    case "task": {
      const selected = aggregate.tasks.find(
        ({ id: taskId }) => taskId === aggregate.dispatch.taskId,
      );
      assert.ok(selected);
      database
        .prepare(
          "UPDATE orchestration_tasks SET revision = ? WHERE task_id = ?",
        )
        .run(input.revision, selected.id);
    }
  }
};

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

  const createRun = (commandId = "command_run_01") =>
    createFixtureRun(database, terminalId, commandId);

  test.each<OrchestrationRevisionFamily>([
    "run",
    "task",
    "attempt",
    "dispatch",
  ])(
    "rolls back Question admission when the %s revision family is saturated",
    (family) => {
      const commandId = `command_question_${family}_revision_saturated`;
      const created = createRun(`command_run_${family}_revision_saturated`);
      saturateOrchestrationRevision(database, created, {
        family,
        revision: MAX_SIGNED_SQLITE_INTEGER,
      });
      const beforeAggregate = showOrchestrationRun(
        database,
        created.aggregate.run.id,
      ).aggregate;
      const beforeCounts = scopedWriteCounts(
        database,
        created.aggregate.run.id,
        commandId,
      );
      const parameters = {
        body: "Must not be persisted",
        commandId,
        coordinatorEpoch: 1 as const,
        dispatchId: beforeAggregate.dispatch.id,
        expectedDispatchRevision: beforeAggregate.dispatch.revision,
        expectedRunRevision: beforeAggregate.run.revision,
        runId: beforeAggregate.run.id,
        subject: "Saturated revision",
      };
      saturatedOrchestrationError(() =>
        openOrchestrationQuestion(
          database,
          { actorId, parameters, requestDigest: digest(parameters) },
          recordedAt,
        ),
      );
      assert.deepEqual(
        showOrchestrationRun(database, beforeAggregate.run.id).aggregate,
        beforeAggregate,
      );
      assert.deepEqual(
        scopedWriteCounts(database, beforeAggregate.run.id, commandId),
        beforeCounts,
      );
    },
  );

  test("advances every bound lifecycle revision to the signed maximum and replays", () => {
    const created = createRun("command_run_bound_revisions_maximum");
    const previousRevision = MAX_SIGNED_SQLITE_INTEGER - 1n;
    (["run", "task", "attempt", "dispatch"] as const).forEach((family) => {
      saturateOrchestrationRevision(database, created, {
        family,
        revision: previousRevision,
      });
    });
    const before = showOrchestrationRun(
      database,
      created.aggregate.run.id,
    ).aggregate;
    const parameters = {
      body: "Advance each lifecycle revision exactly once",
      commandId: "command_question_bound_revisions_maximum",
      coordinatorEpoch: 1 as const,
      dispatchId: before.dispatch.id,
      expectedDispatchRevision: previousRevision.toString(),
      expectedRunRevision: previousRevision.toString(),
      runId: before.run.id,
      subject: "Signed maximum",
    };
    const input = {
      actorId,
      parameters,
      requestDigest: digest(parameters),
    };
    const opened = openOrchestrationQuestion(database, input, recordedAt);
    const duplicate = openOrchestrationQuestion(database, input, recordedAt);
    assert.equal(
      opened.aggregate.run.revision,
      MAX_SIGNED_SQLITE_INTEGER.toString(),
    );
    assert.equal(
      opened.aggregate.dispatch.revision,
      MAX_SIGNED_SQLITE_INTEGER.toString(),
    );
    assert.equal(
      opened.aggregate.attempt.revision,
      MAX_SIGNED_SQLITE_INTEGER.toString(),
    );
    assert.equal(
      opened.aggregate.tasks.find(
        ({ id: taskId }) => taskId === opened.aggregate.dispatch.taskId,
      )?.revision,
      MAX_SIGNED_SQLITE_INTEGER.toString(),
    );
    assert.equal(duplicate.receipt.receiptId, opened.receipt.receiptId);
    assert.equal(duplicate.delivery.id, opened.delivery.id);
  });

  test("fails closed when persisted lifecycle rows form an impossible topology", () => {
    const created = createRun("command_run_topology_corruption");
    database
      .prepare(
        "UPDATE orchestration_attempts SET state = 'waiting-question' WHERE attempt_id = ?",
      )
      .run(created.aggregate.attempt.id);
    assert.throws(
      () => showOrchestrationRun(database, created.aggregate.run.id),
      (error) =>
        error instanceof NodeRuntimeError && error.code === "storage_corrupt",
    );
  });
});
