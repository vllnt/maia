import assert from "node:assert/strict";

import { afterEach, beforeEach, describe, test } from "vitest";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import { MAX_SIGNED_SQLITE_INTEGER } from "../../storage/journal/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";
import {
  cancelOrchestrationQuestion,
  openOrchestrationQuestion,
  replyOrchestrationQuestion,
  settleOrchestrationDispatchTerminal,
} from "../index.js";
import { showOrchestrationRun } from "../inspection/index.js";
import {
  actorId,
  createFixtureRun,
  createFixtureTerminal,
  digest,
  recordedAt,
  saturatedOrchestrationError,
  scopedWriteCounts,
} from "../testing/orchestration-fixture.js";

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

  test.each(["reply", "cancel"] as const)(
    "rolls back a saturated Question revision before %s writes",
    (operation) => {
      const created = createRun(`command_run_question_${operation}_saturated`);
      const openParameters = {
        body: "Can this Question advance?",
        commandId: `command_question_open_for_${operation}_saturation`,
        coordinatorEpoch: 1 as const,
        dispatchId: created.aggregate.dispatch.id,
        expectedDispatchRevision: created.aggregate.dispatch.revision,
        expectedRunRevision: created.aggregate.run.revision,
        runId: created.aggregate.run.id,
        subject: "Revision ceiling",
      };
      const opened = openOrchestrationQuestion(
        database,
        {
          actorId,
          parameters: openParameters,
          requestDigest: digest(openParameters),
        },
        recordedAt,
      );
      const question = opened.aggregate.question;
      assert.ok(question);
      database
        .prepare(
          "UPDATE orchestration_questions SET revision = ? WHERE question_id = ?",
        )
        .run(MAX_SIGNED_SQLITE_INTEGER, question.id);
      const beforeAggregate = showOrchestrationRun(
        database,
        opened.aggregate.run.id,
      ).aggregate;
      const commandId = `command_question_${operation}_saturated`;
      const beforeCounts = scopedWriteCounts(
        database,
        beforeAggregate.run.id,
        commandId,
      );
      const scope = {
        commandId,
        coordinatorEpoch: 1 as const,
        dispatchId: beforeAggregate.dispatch.id,
        expectedDispatchRevision: beforeAggregate.dispatch.revision,
        expectedQuestionRevision: MAX_SIGNED_SQLITE_INTEGER.toString(),
        expectedRunRevision: beforeAggregate.run.revision,
        questionId: question.id,
        runId: beforeAggregate.run.id,
      };
      saturatedOrchestrationError(() => {
        if (operation === "cancel") {
          return cancelOrchestrationQuestion(
            database,
            { actorId, parameters: scope, requestDigest: digest(scope) },
            recordedAt,
          );
        }
        const parameters = { ...scope, answer: "No write" };
        return replyOrchestrationQuestion(
          database,
          { actorId, parameters, requestDigest: digest(parameters) },
          recordedAt,
        );
      });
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

  test("rejects an impossible lifecycle pre-state before mutation or receipt persistence", () => {
    const created = createRun("command_run_transaction_guard");
    database
      .prepare(
        "UPDATE orchestration_attempts SET state = 'waiting-question' WHERE attempt_id = ?",
      )
      .run(created.aggregate.attempt.id);
    const snapshot = () => ({
      attempts: database
        .prepare(
          "SELECT attempt_id, state, revision FROM orchestration_attempts WHERE run_id = ?",
        )
        .all(created.aggregate.run.id),
      commands: database
        .prepare(
          `SELECT
            (SELECT count(*) FROM command_receipts WHERE command_id = ?) AS receipts,
            (SELECT count(*) FROM domain_events WHERE command_id = ?) AS events`,
        )
        .get(
          "command_settle_invalid_prestate",
          "command_settle_invalid_prestate",
        ),
      dispatches: database
        .prepare(
          "SELECT dispatch_id, state, revision FROM orchestration_dispatches WHERE run_id = ?",
        )
        .all(created.aggregate.run.id),
      runs: database
        .prepare(
          "SELECT run_id, state, revision FROM orchestration_runs WHERE run_id = ?",
        )
        .all(created.aggregate.run.id),
      tasks: database
        .prepare(
          "SELECT task_id, state, revision FROM orchestration_tasks WHERE run_id = ? ORDER BY task_id",
        )
        .all(created.aggregate.run.id),
    });
    const before = snapshot();
    const parameters = {
      commandId: "command_settle_invalid_prestate",
      coordinatorEpoch: 1 as const,
      dispatchId: created.aggregate.dispatch.id,
      expectedDispatchRevision: created.aggregate.dispatch.revision,
      expectedRunRevision: created.aggregate.run.revision,
      runId: created.aggregate.run.id,
    };
    assert.throws(
      () =>
        settleOrchestrationDispatchTerminal(
          database,
          { actorId, parameters, requestDigest: digest(parameters) },
          recordedAt,
        ),
      (error) =>
        error instanceof NodeRuntimeError && error.code === "storage_corrupt",
    );
    assert.deepEqual(snapshot(), before);
  });

  test("rejects a nonlocal mutation actor before audit or lifecycle writes", () => {
    const created = createRun("command_run_actor_guard");
    const commandId = "command_question_nonlocal_actor";
    const snapshot = () => ({
      audit: database
        .prepare(
          `SELECT
            (SELECT count(*) FROM command_receipts WHERE command_id = ?) AS receipts,
            (SELECT count(*) FROM domain_events WHERE command_id = ?) AS events`,
        )
        .get(commandId, commandId),
      lifecycle: database
        .prepare(
          `SELECT 'run' AS kind, run_id AS id, state, revision
             FROM orchestration_runs WHERE run_id = ?
           UNION ALL
           SELECT 'attempt', attempt_id, state, revision
             FROM orchestration_attempts WHERE run_id = ?
           UNION ALL
           SELECT 'dispatch', dispatch_id, state, revision
             FROM orchestration_dispatches WHERE run_id = ?
           UNION ALL
           SELECT 'task', task_id, state, revision
             FROM orchestration_tasks WHERE run_id = ?
           ORDER BY kind, id`,
        )
        .all(
          created.aggregate.run.id,
          created.aggregate.run.id,
          created.aggregate.run.id,
          created.aggregate.run.id,
        ),
      records: database
        .prepare(
          `SELECT
            (SELECT count(*) FROM orchestration_questions WHERE run_id = ?) AS questions,
            (SELECT count(*) FROM orchestration_messages WHERE run_id = ?) AS messages,
            (SELECT count(*) FROM orchestration_deliveries d
               JOIN orchestration_mailboxes m ON m.mailbox_id = d.mailbox_id
               WHERE m.run_id = ?) AS deliveries`,
        )
        .get(
          created.aggregate.run.id,
          created.aggregate.run.id,
          created.aggregate.run.id,
        ),
    });
    const before = snapshot();
    const parameters = {
      body: "This actor has no authority",
      commandId,
      coordinatorEpoch: 1 as const,
      dispatchId: created.aggregate.dispatch.id,
      expectedDispatchRevision: created.aggregate.dispatch.revision,
      expectedRunRevision: created.aggregate.run.revision,
      runId: created.aggregate.run.id,
      subject: "Denied",
    };
    assert.throws(
      () =>
        openOrchestrationQuestion(
          database,
          {
            actorId: "actor_other",
            parameters,
            requestDigest: digest(parameters),
          },
          recordedAt,
        ),
      (error) =>
        error instanceof NodeRuntimeError &&
        error.code === "authentication_failed",
    );
    assert.deepEqual(snapshot(), before);
  });

  test("enforces composite scope, recipient-mailbox integrity, and exact failure tuples in SQLite", () => {
    const first = createRun("command_run_integrity_01");
    const second = createRun("command_run_integrity_02");
    const firstTask = first.aggregate.tasks[0];
    const secondTask = second.aggregate.tasks[0];
    assert.ok(firstTask && secondTask);
    assert.throws(() =>
      database
        .prepare(
          `INSERT INTO orchestration_attempts(
            attempt_id, run_id, task_id, ordinal, state, revision,
            created_at, updated_at
          ) VALUES ('attempt_second_for_run', ?, ?, 1, 'active', 1, ?, ?)`,
        )
        .run(
          first.aggregate.run.id,
          first.aggregate.dispatch.taskId,
          recordedAt,
          recordedAt,
        ),
    );
    assert.throws(() =>
      database
        .prepare(
          `INSERT INTO orchestration_task_dependencies(
            run_id, task_id, dependency_task_id, position
          ) VALUES (?, ?, ?, 99)`,
        )
        .run(first.aggregate.run.id, firstTask.id, secondTask.id),
    );
    const runMailbox = first.aggregate.mailboxes.find(
      (mailbox) => mailbox.owner.kind === "run",
    );
    assert.ok(runMailbox);
    assert.throws(() =>
      database
        .prepare(
          `UPDATE orchestration_messages SET recipient_mailbox_id = ?
           WHERE message_id = ?`,
        )
        .run(runMailbox.id, first.initialDelivery.message.id),
    );
    assert.throws(() =>
      database
        .prepare(
          `UPDATE orchestration_dispatches SET state = 'failed',
            failure_code = 'platform_unsupported', failure_platform = 'darwin'
           WHERE dispatch_id = ?`,
        )
        .run(first.aggregate.dispatch.id),
    );
    assert.equal(
      showOrchestrationRun(database, first.aggregate.run.id).aggregate.run
        .state,
      "active",
    );
  });
});
