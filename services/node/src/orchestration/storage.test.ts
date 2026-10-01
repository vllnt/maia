import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  MAX_ORCHESTRATION_CHECK_RESULT_BYTES,
  MAX_ORCHESTRATION_DELIVERIES_PER_MAILBOX,
  MAX_ORCHESTRATION_DELIVERY_ATTEMPTS,
  MAX_ORCHESTRATION_TASK_LIST_RESULT_BYTES,
  MAX_ORCHESTRATION_TASK_SHOW_RESULT_BYTES,
  type OrchestrationRunCreateParameters,
  type OrchestrationTaskInput,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, test } from "vitest";

import { NodeRuntimeError } from "../runtime/errors.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
} from "../session/storage/testing/database.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/migrations.js";
import { MAX_SIGNED_SQLITE_INTEGER } from "../storage/sqlite-integer.js";
import { createTerminal } from "../terminal/storage/create.js";
import { terminalCreateRequestDigest } from "../terminal/storage/request-digest.js";

import {
  cancelOrchestrationQuestion,
  openOrchestrationQuestion,
  replyOrchestrationQuestion,
  settleOrchestrationDispatchTerminal,
} from "./mutations.js";
import {
  acknowledgeOrchestrationDelivery,
  checkOrchestrationInbox,
  createOrchestrationRun,
  encodedOrchestrationTaskListResult,
  encodedOrchestrationTaskShowResult,
  listOrchestrationRuns,
  listOrchestrationTasks,
  publishMessage,
  showOrchestrationRun,
  showOrchestrationTask,
} from "./storage.js";

const actorId = "actor_local_user";
const recordedAt = "2026-08-11T20:00:00.000Z";
const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const task = (
  clientKey: string,
  dependsOn: readonly string[],
  objective = `complete ${clientKey}`,
): OrchestrationTaskInput => ({ clientKey, dependsOn, objective });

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

const scopedWriteCounts = (
  database: DatabaseSync,
  runId: string,
  commandId: string,
) =>
  database
    .prepare(
      `SELECT
        (SELECT count(*) FROM orchestration_questions
          WHERE run_id = ?) AS questions,
        (SELECT count(*) FROM orchestration_messages
          WHERE run_id = ?) AS messages,
        (SELECT count(*) FROM orchestration_deliveries AS delivery
          JOIN orchestration_mailboxes AS mailbox
            ON mailbox.mailbox_id = delivery.mailbox_id
          WHERE mailbox.run_id = ?) AS deliveries,
        (SELECT count(*) FROM command_receipts
          WHERE command_id = ?) AS receipts`,
    )
    .get(runId, runId, runId, commandId);

const saturatedOrchestrationError = (run: () => unknown): void => {
  let failure: unknown;
  try {
    run();
  } catch (error) {
    failure = error;
  }
  assert.ok(failure instanceof NodeRuntimeError);
  assert.equal(failure.code, "saturated");
};

describe("local-v1 orchestration storage", () => {
  let database = makeSessionTestDatabase();
  let terminalId = "";

  beforeEach(() => {
    database = makeSessionTestDatabase();
    const terminalParameters = {
      commandId: "command_terminal_orchestration",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    terminalId = createTerminal(
      database,
      {
        actorId,
        parameters: terminalParameters,
        platform: "darwin",
        requestDigest: terminalCreateRequestDigest(terminalParameters),
      },
      recordedAt,
    ).terminal.id;
  });

  afterEach(() => {
    database.close();
  });

  const createParameters = (
    commandId: string,
    tasks: readonly OrchestrationTaskInput[] = [
      task("root", ["leaf"]),
      task("leaf", []),
    ],
  ): OrchestrationRunCreateParameters => ({
    commandId,
    expectedRevision: "0",
    graph: {
      dispatchTaskKey: "leaf",
      rootTaskKey: "root",
      tasks,
    },
    terminalId,
    workspaceId: "workspace_01",
  });

  const createRun = (commandId = "command_run_01") => {
    const parameters = createParameters(commandId);
    return createOrchestrationRun(
      database,
      { actorId, parameters, requestDigest: digest(parameters) },
      recordedAt,
    );
  };

  const attachLiveSidecar = (
    targetTerminalId: string,
    deletedAt?: string,
  ): void => {
    database
      .prepare(
        `INSERT INTO terminal_live_generations(
          terminal_id, generation, cleanup_state, created_at, updated_at
        ) VALUES (?, 1, 'pending', ?, ?)`,
      )
      .run(targetTerminalId, recordedAt, recordedAt);
    database
      .prepare(
        `INSERT INTO terminal_live_sessions(
          terminal_id, generation, state, cleanup_state, revision,
          columns, rows, deleted_at, created_at, updated_at
        ) VALUES (?, 1, 'creating', 'pending', 1, 80, 24,
          NULLIF(?, ''), ?, ?)`,
      )
      .run(targetTerminalId, deletedAt ?? "", recordedAt, recordedAt);
  };

  test("rejects a Run dispatch on a held Project and admits it after release", () => {
    const holdId = `hold_${"e".repeat(32)}`;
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
    assert.equal(
      database.prepare("SELECT count(*) AS value FROM orchestration_runs").get()
        ?.value,
      0,
    );
    database.exec(
      `UPDATE holds SET state = 'released', revision = 2 WHERE hold_id = '${holdId}'`,
    );
    assert.equal(createRun("command_run_released").delivery, "new");
  });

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

  test("lists workspace Runs by sequence and fails closed for an unknown workspace", () => {
    const first = createRun("command_run_list_01");
    const second = createRun("command_run_list_02");
    const third = createRun("command_run_list_03");
    const emptyWorkspace = "workspace_list_empty";
    seedSessionTestWorkspace(database, {
      projectId: "project_01",
      revision: 1n,
      workspaceId: emptyWorkspace,
    });
    const empty = listOrchestrationRuns(database, {
      afterCursor: "0",
      limit: 2,
      workspaceId: emptyWorkspace,
    });
    assert.equal(empty.items.length, 0);
    assert.equal(empty.nextCursor, undefined);
    const firstPage = listOrchestrationRuns(database, {
      afterCursor: "0",
      limit: 2,
      workspaceId: "workspace_01",
    });
    assert.deepEqual(
      firstPage.items.map((run) => run.id),
      [first.aggregate.run.id, second.aggregate.run.id],
    );
    assert.equal(typeof firstPage.nextCursor, "string");
    const secondPage = listOrchestrationRuns(database, {
      afterCursor: firstPage.nextCursor ?? "0",
      limit: 2,
      workspaceId: "workspace_01",
    });
    assert.deepEqual(
      secondPage.items.map((run) => run.id),
      [third.aggregate.run.id],
    );
    assert.equal(secondPage.nextCursor, undefined);
    assert.equal(
      secondPage.items.every((run) => run.workspaceId === "workspace_01"),
      true,
    );
    assert.throws(
      () =>
        listOrchestrationRuns(database, {
          afterCursor: "0",
          limit: 2,
          workspaceId: "workspace_missing",
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError &&
        error.code === "resource_not_found",
    );
  });

  test("lists Run-scoped Tasks by sequence and fails closed for another Run", () => {
    const first = createRun("command_run_task_list_01");
    const secondWorkspace = "workspace_task_list_other";
    seedSessionTestWorkspace(database, {
      projectId: "project_01",
      revision: 1n,
      workspaceId: secondWorkspace,
    });
    const secondTerminalParameters = {
      commandId: "command_terminal_task_list_other",
      expectedRevision: "0",
      workspaceId: secondWorkspace,
    } as const;
    const secondTerminalId = createTerminal(
      database,
      {
        actorId,
        parameters: secondTerminalParameters,
        platform: "darwin",
        requestDigest: terminalCreateRequestDigest(secondTerminalParameters),
      },
      recordedAt,
    ).terminal.id;
    const secondParameters = {
      ...createParameters("command_run_task_list_02"),
      terminalId: secondTerminalId,
      workspaceId: secondWorkspace,
    };
    const second = createOrchestrationRun(
      database,
      {
        actorId,
        parameters: secondParameters,
        requestDigest: digest(secondParameters),
      },
      recordedAt,
    );
    const empty = listOrchestrationTasks(database, {
      afterCursor: String(Number.MAX_SAFE_INTEGER),
      limit: 32,
      runId: first.aggregate.run.id,
    });
    assert.deepEqual(empty.items, []);
    assert.equal(empty.nextCursor, undefined);
    assert.equal(empty.runId, first.aggregate.run.id);
    const firstPage = listOrchestrationTasks(database, {
      afterCursor: "0",
      limit: 1,
      runId: first.aggregate.run.id,
    });
    assert.equal(firstPage.items.length, 1);
    assert.equal(firstPage.items[0]?.id, first.aggregate.tasks[0]?.id);
    assert.equal(firstPage.items[0]?.runId, first.aggregate.run.id);
    assert.equal("objective" in (firstPage.items[0] ?? {}), false);
    assert.equal(typeof firstPage.nextCursor, "string");
    const secondPage = listOrchestrationTasks(database, {
      afterCursor: firstPage.nextCursor ?? "0",
      limit: 1,
      runId: first.aggregate.run.id,
    });
    assert.equal(secondPage.items[0]?.id, first.aggregate.tasks[1]?.id);
    assert.equal(secondPage.nextCursor, undefined);
    const other = listOrchestrationTasks(database, {
      afterCursor: "0",
      limit: 32,
      runId: second.aggregate.run.id,
    });
    assert.equal(
      other.items.every((task) => task.runId === second.aggregate.run.id),
      true,
    );
    assert.equal(
      other.items.some((task) =>
        first.aggregate.tasks.some((owned) => owned.id === task.id),
      ),
      false,
    );
    assert.throws(
      () =>
        listOrchestrationTasks(database, {
          afterCursor: "0",
          limit: 32,
          runId: "run_missing",
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError &&
        error.code === "resource_not_found",
    );
    const selected = database
      .prepare(
        `SELECT task_id AS id, run_id AS runId, client_key AS clientKey,
           workspace_id AS workspaceId, state, revision,
           created_at AS createdAt, updated_at AS updatedAt, sequence
         FROM orchestration_tasks WHERE run_id = ? ORDER BY sequence`,
      )
      .all(first.aggregate.run.id) as readonly Record<string, unknown>[];
    assert.equal(
      selected.every((row) => !Object.hasOwn(row, "objective")),
      true,
    );
    assert.throws(
      () =>
        encodedOrchestrationTaskListResult({
          items: [],
          nextCursor: undefined,
          padding: "x".repeat(MAX_ORCHESTRATION_TASK_LIST_RESULT_BYTES),
          runId: first.aggregate.run.id,
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError && error.code === "frame_too_large",
    );
  });

  test("shows one Run-scoped Task, fails closed across Runs, and writes nothing", () => {
    const firstParameters = createParameters("command_run_task_show_01", [
      task("root", ["mid", "leaf"], "Coordinate the bounded three-task run"),
      task("mid", ["leaf"], "Inspect the intermediate objective"),
      task("leaf", [], "Inspect the selected dispatch objective"),
    ]);
    const first = createOrchestrationRun(
      database,
      {
        actorId,
        parameters: firstParameters,
        requestDigest: digest(firstParameters),
      },
      recordedAt,
    );
    const secondWorkspace = "workspace_task_show_other";
    seedSessionTestWorkspace(database, {
      projectId: "project_01",
      revision: 1n,
      workspaceId: secondWorkspace,
    });
    const secondTerminalParameters = {
      commandId: "command_terminal_task_show_other",
      expectedRevision: "0",
      workspaceId: secondWorkspace,
    } as const;
    const secondTerminalId = createTerminal(
      database,
      {
        actorId,
        parameters: secondTerminalParameters,
        platform: "darwin",
        requestDigest: terminalCreateRequestDigest(secondTerminalParameters),
      },
      recordedAt,
    ).terminal.id;
    const secondParameters = {
      ...createParameters("command_run_task_show_02"),
      terminalId: secondTerminalId,
      workspaceId: secondWorkspace,
    };
    const second = createOrchestrationRun(
      database,
      {
        actorId,
        parameters: secondParameters,
        requestDigest: digest(secondParameters),
      },
      recordedAt,
    );
    const dispatchTask = first.aggregate.tasks.find(
      (item) => item.id === first.aggregate.run.dispatchTaskId,
    );
    const midTask = first.aggregate.tasks.find(
      (item) => item.clientKey === "mid",
    );
    const rootTask = first.aggregate.tasks.find(
      (item) => item.clientKey === "root",
    );
    assert.ok(dispatchTask);
    assert.ok(midTask);
    assert.ok(rootTask);
    const siblingObjective = "x".repeat(4096);
    const insertSibling = database.prepare(
      `INSERT INTO orchestration_tasks (
         task_id, run_id, client_key, workspace_id, objective, state, revision,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'pending', 1, ?, ?)`,
    );
    Array.from({ length: 20 }, (_, index) =>
      insertSibling.run(
        `task_pad_${String(index).padStart(2, "0")}`,
        first.aggregate.run.id,
        `pad${String(index).padStart(2, "0")}`,
        first.aggregate.run.workspaceId,
        siblingObjective,
        recordedAt,
        recordedAt,
      ),
    );
    const shown = showOrchestrationTask(database, {
      runId: first.aggregate.run.id,
      taskId: dispatchTask.id,
    });
    assert.equal(shown.method, "run.task.show");
    assert.equal(shown.runId, first.aggregate.run.id);
    assert.equal(shown.taskId, dispatchTask.id);
    assert.equal(shown.task.id, dispatchTask.id);
    assert.equal(shown.task.runId, first.aggregate.run.id);
    assert.equal(
      shown.task.objective,
      "Inspect the selected dispatch objective",
    );
    assert.deepEqual(shown.task.dependencyTaskIds, []);
    assert.equal(JSON.stringify(shown).includes(siblingObjective), false);
    assert.equal(
      Buffer.byteLength(JSON.stringify(shown), "utf8") <=
        MAX_ORCHESTRATION_TASK_SHOW_RESULT_BYTES,
      true,
    );
    const shownMid = showOrchestrationTask(database, {
      runId: first.aggregate.run.id,
      taskId: midTask.id,
    });
    assert.equal(shownMid.task.objective, "Inspect the intermediate objective");
    assert.deepEqual(shownMid.task.dependencyTaskIds, [dispatchTask.id]);
    assert.equal(shownMid.task.dependencyTaskIds.includes("leaf"), false);
    const mailboxRevisions = (runId: string) =>
      database
        .prepare(
          `SELECT revision AS revision FROM orchestration_mailboxes
           WHERE run_id = ? ORDER BY mailbox_id`,
        )
        .all(runId);
    const deliveryAttempts = (runId: string) =>
      database
        .prepare(
          `SELECT delivery.attempt_count AS attemptCount
           FROM orchestration_deliveries AS delivery
           JOIN orchestration_mailboxes AS mailbox
             ON mailbox.mailbox_id = delivery.mailbox_id
           WHERE mailbox.run_id = ?`,
        )
        .all(runId);
    const taskRevision = (taskId: string) =>
      database
        .prepare(
          "SELECT revision AS revision FROM orchestration_tasks WHERE task_id = ?",
        )
        .get(taskId);
    const mailboxBefore = mailboxRevisions(first.aggregate.run.id);
    const deliveryBefore = deliveryAttempts(first.aggregate.run.id);
    const taskRevisionBefore = taskRevision(dispatchTask.id);
    showOrchestrationTask(database, {
      runId: first.aggregate.run.id,
      taskId: dispatchTask.id,
    });
    assert.deepEqual(mailboxRevisions(first.aggregate.run.id), mailboxBefore);
    assert.deepEqual(deliveryAttempts(first.aggregate.run.id), deliveryBefore);
    assert.deepEqual(taskRevision(dispatchTask.id), taskRevisionBefore);
    assert.throws(
      () =>
        showOrchestrationTask(database, {
          runId: "run_missing",
          taskId: dispatchTask.id,
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError &&
        error.code === "resource_not_found",
    );
    assert.throws(
      () =>
        showOrchestrationTask(database, {
          runId: first.aggregate.run.id,
          taskId: "task_missing",
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError &&
        error.code === "resource_not_found",
    );
    assert.throws(
      () =>
        showOrchestrationTask(database, {
          runId: first.aggregate.run.id,
          taskId: second.aggregate.tasks[0]?.id ?? "task_other",
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError &&
        error.code === "resource_not_found",
    );
    assert.throws(
      () =>
        encodedOrchestrationTaskShowResult({
          method: "run.task.show",
          padding: "x".repeat(MAX_ORCHESTRATION_TASK_SHOW_RESULT_BYTES),
          runId: first.aggregate.run.id,
          task: shown.task,
          taskId: dispatchTask.id,
        }),
      (error: unknown) =>
        error instanceof NodeRuntimeError && error.code === "frame_too_large",
    );
  });
});
