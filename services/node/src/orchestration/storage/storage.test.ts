import assert from "node:assert/strict";

import { afterEach, beforeEach, describe, test } from "vitest";

import { MAX_SIGNED_SQLITE_INTEGER } from "../../storage/journal/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";
import {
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

  test("settles only from the exact unavailable Terminal and replays duplicate settlement", () => {
    const created = createRun();
    const parameters = {
      commandId: "command_dispatch_settle",
      coordinatorEpoch: 1 as const,
      dispatchId: created.aggregate.dispatch.id,
      expectedDispatchRevision: "1",
      expectedRunRevision: "1",
      runId: created.aggregate.run.id,
    };
    const first = settleOrchestrationDispatchTerminal(
      database,
      { actorId, parameters, requestDigest: digest(parameters) },
      recordedAt,
    );
    const duplicate = settleOrchestrationDispatchTerminal(
      database,
      { actorId, parameters, requestDigest: digest(parameters) },
      recordedAt,
    );
    assert.equal(first.aggregate.run.state, "failed");
    if (first.aggregate.dispatch.state !== "failed") {
      throw new Error("The settled Dispatch did not enter failed state.");
    }
    assert.deepEqual(first.aggregate.dispatch.failure, {
      code: "terminal_containment_unsupported",
      platform: "darwin",
    });
    assert.equal(duplicate.receipt.receiptId, first.receipt.receiptId);
    assert.equal(duplicate.delivery.id, first.delivery.id);
  });

  test("advances a Question revision to the signed maximum and replays the reply", () => {
    const created = createRun("command_run_question_revision_maximum");
    const openParameters = {
      body: "Can the Question reach the signed maximum?",
      commandId: "command_question_open_revision_maximum",
      coordinatorEpoch: 1 as const,
      dispatchId: created.aggregate.dispatch.id,
      expectedDispatchRevision: created.aggregate.dispatch.revision,
      expectedRunRevision: created.aggregate.run.revision,
      runId: created.aggregate.run.id,
      subject: "Question maximum",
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
    const previousRevision = MAX_SIGNED_SQLITE_INTEGER - 1n;
    database
      .prepare(
        "UPDATE orchestration_questions SET revision = ? WHERE question_id = ?",
      )
      .run(previousRevision, question.id);
    const parameters = {
      answer: "Yes, once",
      commandId: "command_question_reply_revision_maximum",
      coordinatorEpoch: 1 as const,
      dispatchId: opened.aggregate.dispatch.id,
      expectedDispatchRevision: opened.aggregate.dispatch.revision,
      expectedQuestionRevision: previousRevision.toString(),
      expectedRunRevision: opened.aggregate.run.revision,
      questionId: question.id,
      runId: opened.aggregate.run.id,
    };
    const input = {
      actorId,
      parameters,
      requestDigest: digest(parameters),
    };
    const replied = replyOrchestrationQuestion(database, input, recordedAt);
    const duplicate = replyOrchestrationQuestion(database, input, recordedAt);
    assert.equal(
      replied.aggregate.question?.revision,
      MAX_SIGNED_SQLITE_INTEGER.toString(),
    );
    assert.equal(duplicate.receipt.receiptId, replied.receipt.receiptId);
    assert.equal(duplicate.delivery?.id, replied.delivery?.id);
  });

  test.each(["head_sequence", "revision"] as const)(
    "preflights a saturated Mailbox %s before Question lifecycle writes",
    (field) => {
      const created = createRun(`command_run_mailbox_${field}_saturated`);
      const runMailbox = created.aggregate.mailboxes.find(
        ({ owner }) => owner.kind === "run",
      );
      assert.ok(runMailbox);
      database
        .prepare(
          `UPDATE orchestration_mailboxes SET ${field} = ? WHERE mailbox_id = ?`,
        )
        .run(MAX_SIGNED_SQLITE_INTEGER, runMailbox.id);
      if (field === "revision") {
        database
          .prepare(
            `UPDATE aggregate_revisions SET revision = ?
             WHERE aggregate_type = 'orchestration-mailbox'
               AND aggregate_id = ?`,
          )
          .run(MAX_SIGNED_SQLITE_INTEGER, runMailbox.id);
      }
      const beforeAggregate = showOrchestrationRun(
        database,
        created.aggregate.run.id,
      ).aggregate;
      const commandId = `command_question_mailbox_${field}_saturated`;
      const beforeCounts = scopedWriteCounts(
        database,
        beforeAggregate.run.id,
        commandId,
      );
      const parameters = {
        body: "No publication",
        commandId,
        coordinatorEpoch: 1 as const,
        dispatchId: beforeAggregate.dispatch.id,
        expectedDispatchRevision: beforeAggregate.dispatch.revision,
        expectedRunRevision: beforeAggregate.run.revision,
        runId: beforeAggregate.run.id,
        subject: "Mailbox saturated",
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

  test("preflights all settlement revisions before the first Task write", () => {
    const created = createRun("command_run_settlement_revision_saturated");
    const lastTask = created.aggregate.tasks.at(-1);
    assert.ok(lastTask);
    database
      .prepare("UPDATE orchestration_tasks SET revision = ? WHERE task_id = ?")
      .run(MAX_SIGNED_SQLITE_INTEGER, lastTask.id);
    const beforeAggregate = showOrchestrationRun(
      database,
      created.aggregate.run.id,
    ).aggregate;
    const commandId = "command_settlement_revision_saturated";
    const beforeCounts = scopedWriteCounts(
      database,
      beforeAggregate.run.id,
      commandId,
    );
    const parameters = {
      commandId,
      coordinatorEpoch: 1 as const,
      dispatchId: beforeAggregate.dispatch.id,
      expectedDispatchRevision: beforeAggregate.dispatch.revision,
      expectedRunRevision: beforeAggregate.run.revision,
      runId: beforeAggregate.run.id,
    };
    saturatedOrchestrationError(() =>
      settleOrchestrationDispatchTerminal(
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
  });
});
