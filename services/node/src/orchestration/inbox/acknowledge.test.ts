import assert from "node:assert/strict";

import { afterEach, beforeEach, describe, test } from "vitest";

import { MAX_SIGNED_SQLITE_INTEGER } from "../../storage/journal/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";
import {
  openOrchestrationQuestion,
  replyOrchestrationQuestion,
} from "../index.js";
import {
  actorId,
  createFixtureRun,
  createFixtureTerminal,
  digest,
  recordedAt,
  saturatedOrchestrationError,
  scopedWriteCounts,
} from "../testing/orchestration-fixture.js";

import { acknowledgeOrchestrationDelivery } from "./acknowledge.js";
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

  test("redelivers pending mail, acknowledges once, and emits no second acknowledgement event for a new idempotent command", () => {
    const created = createRun();
    const dispatch = created.aggregate.dispatch;
    const owner = { id: dispatch.id, kind: "dispatch" as const };
    const first = checkOrchestrationInbox(
      database,
      { coordinatorEpoch: 1, limit: 8, owner, runId: created.aggregate.run.id },
      recordedAt,
    );
    const second = checkOrchestrationInbox(
      database,
      { coordinatorEpoch: 1, limit: 8, owner, runId: created.aggregate.run.id },
      recordedAt,
    );
    assert.equal(first.items[0]?.state, "pending");
    assert.equal(first.items[0]?.attemptCount, 1);
    assert.equal(second.items[0]?.attemptCount, 2);

    const firstAckParameters = {
      commandId: "command_ack_01",
      coordinatorEpoch: 1 as const,
      deliveryId: created.initialDelivery.id,
      expectedMailboxRevision: second.mailbox.revision,
      owner,
      runId: created.aggregate.run.id,
    };
    const firstAck = acknowledgeOrchestrationDelivery(
      database,
      {
        actorId,
        parameters: firstAckParameters,
        requestDigest: digest(firstAckParameters),
      },
      recordedAt,
    );
    const secondAckParameters = {
      ...firstAckParameters,
      commandId: "command_ack_02",
      expectedMailboxRevision: firstAck.mailbox.revision,
    };
    const secondAck = acknowledgeOrchestrationDelivery(
      database,
      {
        actorId,
        parameters: secondAckParameters,
        requestDigest: digest(secondAckParameters),
      },
      recordedAt,
    );
    assert.equal(secondAck.delivery.state, "acknowledged");
    assert.equal(secondAck.mailbox.revision, firstAck.mailbox.revision);
    assert.notEqual(secondAck.receipt.receiptId, firstAck.receipt.receiptId);
    const count = database
      .prepare(
        "SELECT count(*) AS value FROM domain_events WHERE event_type = 'delivery.acknowledged'",
      )
      .get() as { readonly value: number };
    assert.equal(count.value, 1);

    const openedParameters = {
      body: "Create a second Delivery",
      commandId: "command_ack_source_question_open",
      coordinatorEpoch: 1 as const,
      dispatchId: dispatch.id,
      expectedDispatchRevision: created.aggregate.dispatch.revision,
      expectedRunRevision: created.aggregate.run.revision,
      runId: created.aggregate.run.id,
      subject: "Second Delivery",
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
    const openedQuestion = opened.aggregate.question;
    assert.ok(openedQuestion);
    const replyParameters = {
      answer: "Create it",
      commandId: "command_ack_source_question_reply",
      coordinatorEpoch: 1 as const,
      dispatchId: dispatch.id,
      expectedDispatchRevision: opened.aggregate.dispatch.revision,
      expectedQuestionRevision: openedQuestion.revision,
      expectedRunRevision: opened.aggregate.run.revision,
      questionId: openedQuestion.id,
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
    const secondDeliveryPage = checkOrchestrationInbox(
      database,
      {
        coordinatorEpoch: 1,
        limit: 8,
        owner,
        runId: created.aggregate.run.id,
      },
      recordedAt,
    );
    assert.equal(secondDeliveryPage.items.length, 1);
    const secondDelivery = secondDeliveryPage.items[0];
    assert.ok(secondDelivery);
    assert.equal(secondDelivery.id, replied.delivery.id);
    const secondDeliveryAckParameters = {
      commandId: "command_ack_second_delivery",
      coordinatorEpoch: 1 as const,
      deliveryId: secondDelivery.id,
      expectedMailboxRevision: secondDeliveryPage.mailbox.revision,
      owner,
      runId: created.aggregate.run.id,
    };
    const secondDeliveryAck = acknowledgeOrchestrationDelivery(
      database,
      {
        actorId,
        parameters: secondDeliveryAckParameters,
        requestDigest: digest(secondDeliveryAckParameters),
      },
      recordedAt,
    );

    database
      .prepare(
        `UPDATE orchestration_deliveries
         SET acknowledgement_command_id = ?
         WHERE delivery_id = ?`,
      )
      .run(secondDeliveryAckParameters.commandId, created.initialDelivery.id);
    const corruptedAliasParameters = {
      ...secondAckParameters,
      commandId: "command_ack_corrupt_source",
      expectedMailboxRevision: secondDeliveryAck.mailbox.revision,
    };
    assert.throws(() =>
      acknowledgeOrchestrationDelivery(
        database,
        {
          actorId,
          parameters: corruptedAliasParameters,
          requestDigest: digest(corruptedAliasParameters),
        },
        recordedAt,
      ),
    );
    const corruptReceiptCount = database
      .prepare(
        "SELECT count(*) AS value FROM command_receipts WHERE command_id = ?",
      )
      .get(corruptedAliasParameters.commandId) as { readonly value: number };
    assert.equal(corruptReceiptCount.value, 0);

    database
      .prepare(
        `UPDATE orchestration_deliveries
         SET acknowledgement_command_id = 'command_terminal_orchestration'
         WHERE delivery_id = ?`,
      )
      .run(created.initialDelivery.id);
    const wrongMethodAliasParameters = {
      ...corruptedAliasParameters,
      commandId: "command_ack_wrong_method_source",
    };
    assert.throws(() =>
      acknowledgeOrchestrationDelivery(
        database,
        {
          actorId,
          parameters: wrongMethodAliasParameters,
          requestDigest: digest(wrongMethodAliasParameters),
        },
        recordedAt,
      ),
    );
  });

  test("rolls back Delivery acknowledgement when its Mailbox revision is saturated", () => {
    const created = createRun("command_run_ack_revision_saturated");
    const mailbox = created.aggregate.mailboxes.find(
      ({ owner }) => owner.kind === "dispatch",
    );
    assert.ok(mailbox);
    database
      .prepare(
        "UPDATE orchestration_mailboxes SET revision = ? WHERE mailbox_id = ?",
      )
      .run(MAX_SIGNED_SQLITE_INTEGER, mailbox.id);
    database
      .prepare(
        `UPDATE aggregate_revisions SET revision = ?
         WHERE aggregate_type = 'orchestration-mailbox' AND aggregate_id = ?`,
      )
      .run(MAX_SIGNED_SQLITE_INTEGER, mailbox.id);
    const commandId = "command_ack_revision_saturated";
    const beforeCounts = scopedWriteCounts(
      database,
      created.aggregate.run.id,
      commandId,
    );
    const beforeDelivery = database
      .prepare(
        `SELECT state, acknowledgement_command_id AS acknowledgementCommandId
         FROM orchestration_deliveries WHERE delivery_id = ?`,
      )
      .get(created.initialDelivery.id);
    const parameters = {
      commandId,
      coordinatorEpoch: 1 as const,
      deliveryId: created.initialDelivery.id,
      expectedMailboxRevision: MAX_SIGNED_SQLITE_INTEGER.toString(),
      owner: { id: created.aggregate.dispatch.id, kind: "dispatch" as const },
      runId: created.aggregate.run.id,
    };
    saturatedOrchestrationError(() =>
      acknowledgeOrchestrationDelivery(
        database,
        { actorId, parameters, requestDigest: digest(parameters) },
        recordedAt,
      ),
    );
    assert.deepEqual(
      database
        .prepare(
          `SELECT state,
             acknowledgement_command_id AS acknowledgementCommandId
           FROM orchestration_deliveries WHERE delivery_id = ?`,
        )
        .get(created.initialDelivery.id),
      beforeDelivery,
    );
    assert.deepEqual(
      scopedWriteCounts(database, created.aggregate.run.id, commandId),
      beforeCounts,
    );
  });

  test("advances a Mailbox acknowledgement to the signed maximum and replays", () => {
    const created = createRun("command_run_ack_revision_maximum");
    const mailbox = created.aggregate.mailboxes.find(
      ({ owner }) => owner.kind === "dispatch",
    );
    assert.ok(mailbox);
    const previousRevision = MAX_SIGNED_SQLITE_INTEGER - 1n;
    database
      .prepare(
        "UPDATE orchestration_mailboxes SET revision = ? WHERE mailbox_id = ?",
      )
      .run(previousRevision, mailbox.id);
    database
      .prepare(
        `UPDATE aggregate_revisions SET revision = ?
         WHERE aggregate_type = 'orchestration-mailbox' AND aggregate_id = ?`,
      )
      .run(previousRevision, mailbox.id);
    const parameters = {
      commandId: "command_ack_revision_maximum",
      coordinatorEpoch: 1 as const,
      deliveryId: created.initialDelivery.id,
      expectedMailboxRevision: previousRevision.toString(),
      owner: { id: created.aggregate.dispatch.id, kind: "dispatch" as const },
      runId: created.aggregate.run.id,
    };
    const input = {
      actorId,
      parameters,
      requestDigest: digest(parameters),
    };
    const acknowledged = acknowledgeOrchestrationDelivery(
      database,
      input,
      recordedAt,
    );
    const duplicate = acknowledgeOrchestrationDelivery(
      database,
      input,
      recordedAt,
    );
    assert.equal(
      acknowledged.mailbox.revision,
      MAX_SIGNED_SQLITE_INTEGER.toString(),
    );
    assert.equal(duplicate.receipt.receiptId, acknowledged.receipt.receiptId);
    assert.equal(duplicate.delivery.state, "acknowledged");
  });
});
