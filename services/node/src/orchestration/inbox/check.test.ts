import assert from "node:assert/strict";
import { Buffer } from "node:buffer";

import {
  MAX_ORCHESTRATION_CHECK_RESULT_BYTES,
  MAX_ORCHESTRATION_DELIVERY_ATTEMPTS,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, test } from "vitest";

import { makeSessionTestDatabase } from "../../testing/database/index.js";
import {
  cancelOrchestrationQuestion,
  openOrchestrationQuestion,
  replyOrchestrationQuestion,
} from "../index.js";
import { publishMessage } from "../storage/index.js";
import {
  actorId,
  createFixtureRun,
  createFixtureTerminal,
  digest,
  recordedAt,
} from "../testing/orchestration-fixture.js";

import { checkOrchestrationInbox } from "./check.js";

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

  test("parks and resumes through a coordinator-authored Question with a byte-safe reply subject", () => {
    const created = createRun();
    const openedParameters = {
      body: "Choose a safe path",
      commandId: "command_question_open",
      coordinatorEpoch: 1 as const,
      dispatchId: created.aggregate.dispatch.id,
      expectedDispatchRevision: "1",
      expectedRunRevision: "1",
      runId: created.aggregate.run.id,
      subject: "é".repeat(64),
    };
    const opened = openOrchestrationQuestion(
      database,
      {
        actorId,
        parameters: openedParameters,
        requestDigest: digest(openedParameters),
      },
      recordedAt,
    );
    assert.equal(opened.aggregate.run.state, "waiting-question");
    assert.equal(opened.delivery?.message.sender.kind, "run-coordinator");
    assert.equal(opened.delivery?.message.sender.actorId, actorId);
    const question = opened.aggregate.question;
    assert.ok(question);
    const runMailbox = opened.aggregate.mailboxes.find(
      (mailbox) => mailbox.owner.kind === "run",
    );
    const dispatchMailbox = opened.aggregate.mailboxes.find(
      (mailbox) => mailbox.owner.kind === "dispatch",
    );
    assert.ok(runMailbox && dispatchMailbox);
    assert.throws(() =>
      database
        .prepare(
          "UPDATE orchestration_messages SET question_id = NULL WHERE message_id = ?",
        )
        .run(question.askMessageId),
    );
    assert.throws(() =>
      database
        .prepare(
          "UPDATE orchestration_messages SET message_type = 'reply' WHERE message_id = ?",
        )
        .run(question.askMessageId),
    );
    assert.throws(() =>
      database
        .prepare(
          `UPDATE orchestration_messages SET recipient_kind = 'dispatch',
             recipient_id = ?, recipient_mailbox_id = ? WHERE message_id = ?`,
        )
        .run(
          opened.aggregate.dispatch.id,
          dispatchMailbox.id,
          question.askMessageId,
        ),
    );

    const replyParameters = {
      answer: "Use the bounded local path",
      commandId: "command_question_reply",
      coordinatorEpoch: 1 as const,
      dispatchId: opened.aggregate.dispatch.id,
      expectedDispatchRevision: opened.aggregate.dispatch.revision,
      expectedQuestionRevision: question.revision,
      expectedRunRevision: opened.aggregate.run.revision,
      questionId: question.id,
      runId: opened.aggregate.run.id,
    };
    const replied = replyOrchestrationQuestion(
      database,
      {
        actorId,
        parameters: replyParameters,
        requestDigest: digest(replyParameters),
      },
      recordedAt,
    );
    assert.equal(replied.aggregate.run.state, "active");
    assert.equal(replied.aggregate.question?.state, "answered");
    assert.equal(replied.delivery?.message.subject, "Question reply");
    const replyMessageId = replied.aggregate.question?.replyMessageId;
    if (replyMessageId === undefined) {
      throw new Error("The answered Question reply Message is missing.");
    }
    assert.throws(() =>
      database
        .prepare(
          "UPDATE orchestration_messages SET question_id = NULL WHERE message_id = ?",
        )
        .run(replyMessageId),
    );
    assert.throws(() =>
      database
        .prepare(
          "UPDATE orchestration_messages SET message_type = 'question' WHERE message_id = ?",
        )
        .run(replyMessageId),
    );
    assert.throws(() =>
      database
        .prepare(
          `UPDATE orchestration_messages SET recipient_kind = 'run',
             recipient_id = ?, recipient_mailbox_id = ? WHERE message_id = ?`,
        )
        .run(opened.aggregate.run.id, runMailbox.id, replyMessageId),
    );

    const staleCancel = {
      commandId: "command_question_cancel_lost_race",
      coordinatorEpoch: 1 as const,
      dispatchId: opened.aggregate.dispatch.id,
      expectedDispatchRevision: opened.aggregate.dispatch.revision,
      expectedQuestionRevision: question.revision,
      expectedRunRevision: opened.aggregate.run.revision,
      questionId: question.id,
      runId: opened.aggregate.run.id,
    };
    assert.throws(() =>
      cancelOrchestrationQuestion(
        database,
        {
          actorId,
          parameters: staleCancel,
          requestDigest: digest(staleCancel),
        },
        recordedAt,
      ),
    );
  });

  test("rejects cross-Run and cross-Dispatch selectors", () => {
    const first = createRun("command_run_scope_01");
    const second = createRun("command_run_scope_02");
    assert.throws(() =>
      checkOrchestrationInbox(
        database,
        {
          coordinatorEpoch: 1,
          limit: 8,
          owner: { id: second.aggregate.dispatch.id, kind: "dispatch" },
          runId: first.aggregate.run.id,
        },
        recordedAt,
      ),
    );
  });

  test("bounds an encoded check page before advancing omitted Deliveries", () => {
    const created = createRun("command_run_check_saturation");
    const owner = {
      id: created.aggregate.dispatch.id,
      kind: "dispatch" as const,
    };
    Array.from({ length: 16 }).forEach(() => {
      publishMessage(
        database,
        {
          body: "b".repeat(4096),
          owner,
          runId: created.aggregate.run.id,
          subject: "s".repeat(128),
          type: "dispatch",
        },
        recordedAt,
      );
    });
    const checked = checkOrchestrationInbox(
      database,
      {
        coordinatorEpoch: 1,
        limit: 16,
        owner,
        runId: created.aggregate.run.id,
      },
      recordedAt,
    );
    assert.ok(checked.items.length > 0 && checked.items.length < 16);
    assert.ok(
      Buffer.byteLength(JSON.stringify(checked), "utf8") <=
        MAX_ORCHESTRATION_CHECK_RESULT_BYTES,
    );
    assert.ok(checked.items.every((delivery) => delivery.attemptCount === 1));
    const omitted = database
      .prepare(
        `SELECT count(*) AS value FROM orchestration_deliveries
         WHERE mailbox_id = ? AND state = 'pending' AND attempt_count = 0`,
      )
      .get(checked.mailbox.id) as { readonly value: number };
    assert.ok(omitted.value > 0);
  });

  test("saturates the Delivery attempt observation counter without overflow", () => {
    const created = createRun("command_run_attempt_saturation");
    const owner = {
      id: created.aggregate.dispatch.id,
      kind: "dispatch" as const,
    };
    database
      .prepare(
        "UPDATE orchestration_deliveries SET attempt_count = ? WHERE delivery_id = ?",
      )
      .run(MAX_ORCHESTRATION_DELIVERY_ATTEMPTS, created.initialDelivery.id);
    const checked = checkOrchestrationInbox(
      database,
      {
        coordinatorEpoch: 1,
        limit: 1,
        owner,
        runId: created.aggregate.run.id,
      },
      recordedAt,
    );
    assert.equal(
      checked.items[0]?.attemptCount,
      MAX_ORCHESTRATION_DELIVERY_ATTEMPTS,
    );
    const persisted = database
      .prepare(
        "SELECT attempt_count AS attemptCount FROM orchestration_deliveries WHERE delivery_id = ?",
      )
      .get(created.initialDelivery.id) as { readonly attemptCount: number };
    assert.equal(persisted.attemptCount, MAX_ORCHESTRATION_DELIVERY_ATTEMPTS);
  });
});
