import assert from "node:assert/strict";
import test from "node:test";

import type {
  OrchestrationAggregate,
  OrchestrationDispatchSettleTerminalResult,
  OrchestrationInboxAckResult,
  OrchestrationQuestionCancelResult,
  OrchestrationQuestionOpenResult,
  OrchestrationQuestionReplyResult,
  OrchestrationRunCreateResult,
  OrchestrationRunShowResult,
} from "@maiaos/sdk";

import {
  formatInboxAck,
  formatQuestionCancel,
  formatQuestionOpen,
  formatRunCreate,
  formatRunShow,
} from "../../command-line/index.js";

import {
  projectDispatchSettleResult,
  projectInboxAckResult,
  projectOrchestrationAggregate,
  projectQuestionCancelResult,
  projectQuestionOpenResult,
  projectQuestionReplyResult,
  projectRunCreateResult,
  projectRunShowResult,
} from "./compact-aggregate.js";

const recordedAt = "2026-08-11T20:00:00.000Z";
const schemaVersion = "maia.orchestration/v1" as const;
const messageSchema = "maia.orchestration-message/v1" as const;
const HARD_COMPACT_BYTES = 64 * 1024;
const HOSTILE_SUBJECT =
  "Work\t\n\r\u001B]0;forged\u0007\u007F\u009F\u2028\u2029";

const question = (state: "answered" | "cancelled" | "open") => ({
  ...(state === "answered"
    ? { answer: "Use the bounded path", replyMessageId: "message_reply" }
    : {}),
  askMessageId: "message_question",
  attemptId: "attempt_01",
  body: "Choose a path",
  createdAt: recordedAt,
  dispatchId: "dispatch_01",
  id: "question_01",
  revision: "1",
  runId: "run_01",
  schemaVersion,
  state,
  subject: "Decision",
  taskId: "task_dispatch",
  updatedAt: recordedAt,
});

const aggregate = (
  state: "active" | "failed" | "waiting-question" = "active",
  questionState?: "answered" | "cancelled" | "open",
  mailboxOrder: "protocol" | "reversed" = "protocol",
): OrchestrationAggregate => {
  const runMailbox = {
    contentBytes: "0",
    createdAt: recordedAt,
    deliveryCount: "0",
    headSequence: "0",
    id: "mailbox_run",
    owner: { id: "run_01", kind: "run" as const },
    revision: "1",
    runId: "run_01",
    schemaVersion,
    updatedAt: recordedAt,
  };
  const dispatchMailbox = {
    contentBytes: "0",
    createdAt: recordedAt,
    deliveryCount: "0",
    headSequence: "0",
    id: "mailbox_dispatch",
    owner: { id: "dispatch_01", kind: "dispatch" as const },
    revision: "1",
    runId: "run_01",
    schemaVersion,
    updatedAt: recordedAt,
  };
  return {
    attempt: {
      createdAt: recordedAt,
      id: "attempt_01",
      ordinal: 1 as const,
      revision: "1",
      runId: "run_01",
      schemaVersion,
      state,
      taskId: "task_dispatch",
      updatedAt: recordedAt,
    },
    dispatch: {
      attemptId: "attempt_01",
      createdAt: recordedAt,
      ...(state === "failed"
        ? {
            failure: {
              code: "terminal_containment_unsupported" as const,
              platform: "darwin" as const,
            },
          }
        : {}),
      id: "dispatch_01",
      revision: "1",
      runId: "run_01",
      schemaVersion,
      state,
      taskId: "task_dispatch",
      terminalId: "terminal_01",
      updatedAt: recordedAt,
    },
    mailboxes:
      mailboxOrder === "reversed"
        ? [dispatchMailbox, runMailbox]
        : [runMailbox, dispatchMailbox],
    ...(questionState === undefined
      ? {}
      : { question: question(questionState) }),
    run: {
      coordinator: { actorId: "actor_local_user" as const, epoch: 1 as const },
      createdAt: recordedAt,
      dispatchTaskId: "task_dispatch",
      id: "run_01",
      revision: "1",
      rootTaskId: "task_root",
      schemaVersion,
      state,
      terminalId: "terminal_01",
      updatedAt: recordedAt,
      workspaceId: "workspace_01",
    },
    tasks: [
      {
        clientKey: "root",
        createdAt: recordedAt,
        dependencyTaskIds: ["task_dispatch"],
        id: "task_root",
        objective: "Coordinate",
        revision: "1",
        runId: "run_01",
        schemaVersion,
        state: state === "failed" ? "failed" : "pending",
        updatedAt: recordedAt,
        workspaceId: "workspace_01",
      },
      {
        clientKey: "dispatch",
        createdAt: recordedAt,
        dependencyTaskIds: [] as string[],
        id: "task_dispatch",
        objective: "Execute",
        revision: "1",
        runId: "run_01",
        schemaVersion,
        state,
        updatedAt: recordedAt,
        workspaceId: "workspace_01",
      },
    ],
  } as OrchestrationAggregate;
};

const message = {
  body: "Dispatch work",
  createdAt: recordedAt,
  digest: "0".repeat(64),
  id: "message_01",
  recipient: { id: "dispatch_01", kind: "dispatch" as const },
  runId: "run_01",
  schemaVersion: messageSchema,
  sender: {
    actorId: "actor_local_user" as const,
    kind: "run-coordinator" as const,
    runId: "run_01",
  },
  subject: "Work",
  type: "dispatch" as const,
};

const pendingDelivery = {
  attemptCount: 0,
  createdAt: recordedAt,
  id: "delivery_01",
  mailboxId: "mailbox_dispatch",
  message,
  sequence: "1",
  state: "pending" as const,
};

const questionDelivery = {
  ...pendingDelivery,
  id: "delivery_question",
  mailboxId: "mailbox_run",
  message: {
    ...message,
    body: "Choose a path",
    id: "message_question_delivery",
    questionId: "question_01",
    recipient: { id: "run_01", kind: "run" as const },
    type: "question" as const,
  },
};

const replyDelivery = {
  ...pendingDelivery,
  id: "delivery_reply",
  message: {
    ...message,
    id: "message_reply_delivery",
    questionId: "question_01",
    type: "reply" as const,
  },
};

const settlementDelivery = {
  ...pendingDelivery,
  id: "delivery_settlement",
  mailboxId: "mailbox_run",
  message: {
    ...message,
    id: "message_settlement_delivery",
    recipient: { id: "run_01", kind: "run" as const },
    type: "dispatch-settled" as const,
  },
};

const receipt = (method: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: recordedAt,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1 as const,
  state: "succeeded" as const,
  target: { id: "run_01", type: "orchestration-run" },
  updatedAt: recordedAt,
});

const wrapFat = (command: string, value: unknown): string =>
  `${JSON.stringify({ ok: true, result: { command, result: value } })}\n`;

const wrapCompact = (value: unknown): string =>
  `${JSON.stringify({ ok: true, result: value })}\n`;

const utf8Bytes = (value: string): number => Buffer.byteLength(value, "utf8");

const assertAlphabetical = (value: unknown): void => {
  if (Array.isArray(value)) {
    value.forEach((item) => {
      assertAlphabetical(item);
    });
    return;
  }
  if (value === null || typeof value !== "object") return;
  const keys = Object.keys(value);
  assert.deepEqual(keys, [...keys].sort());
  keys.forEach((key) => {
    assertAlphabetical((value as Record<string, unknown>)[key]);
  });
};

const assertOmittedNoise = (value: unknown): void => {
  const encoded = JSON.stringify(value);
  assert.doesNotMatch(
    encoded,
    /"tasks"|Coordinate|"objective"|"schemaVersion"|"createdAt"|"updatedAt"|"coordinator"|ordinal/u,
  );
};

const showActive = {
  aggregate: aggregate(),
  method: "run.show" as const,
} as OrchestrationRunShowResult;
const showQuestion = {
  aggregate: aggregate("waiting-question", "open"),
  method: "run.show" as const,
} as OrchestrationRunShowResult;
const createNew = {
  aggregate: aggregate(),
  delivery: "new" as const,
  initialDelivery: pendingDelivery,
  method: "run.create" as const,
  receipt: receipt("run.create"),
} as OrchestrationRunCreateResult;
const openQuestion = {
  aggregate: aggregate("waiting-question", "open"),
  delivery: questionDelivery,
  method: "run.question.open" as const,
  receipt: receipt("run.question.open"),
} as OrchestrationQuestionOpenResult;
const replyQuestion = {
  aggregate: aggregate("active", "answered"),
  delivery: replyDelivery,
  method: "run.question.reply" as const,
  receipt: receipt("run.question.reply"),
} as OrchestrationQuestionReplyResult;
const cancelQuestion = {
  aggregate: aggregate(),
  method: "run.question.cancel" as const,
  receipt: receipt("run.question.cancel"),
} as OrchestrationQuestionCancelResult;
const settleFailed = {
  aggregate: aggregate("failed"),
  delivery: settlementDelivery,
  method: "run.dispatch.settle-terminal" as const,
  receipt: receipt("run.dispatch.settle-terminal"),
} as OrchestrationDispatchSettleTerminalResult;

void test("projects alphabetical compact keys for all six aggregate commands", () => {
  const projected = {
    cancel: projectQuestionCancelResult(cancelQuestion),
    create: projectRunCreateResult(createNew),
    open: projectQuestionOpenResult(openQuestion),
    reply: projectQuestionReplyResult(replyQuestion),
    settle: projectDispatchSettleResult(settleFailed),
    show: projectRunShowResult(showActive),
  };
  assert.deepEqual(Object.keys(projected.show), ["aggregate", "command"]);
  assert.deepEqual(Object.keys(projected.create), [
    "aggregate",
    "command",
    "delivery",
    "initialDelivery",
    "receipt",
  ]);
  assert.deepEqual(Object.keys(projected.open), [
    "aggregate",
    "command",
    "delivery",
    "receipt",
  ]);
  assert.deepEqual(Object.keys(projected.cancel), [
    "aggregate",
    "command",
    "receipt",
  ]);
  assert.equal("delivery" in projected.cancel, false);
  assertAlphabetical(projected);
  assertOmittedNoise(projected);
  assert.equal(projected.show.aggregate.taskCount, 2);
  assert.equal(projected.create.delivery, "new");
  assert.equal("body" in projected.create.initialDelivery, false);
  assert.equal(projected.open.delivery.questionId, "question_01");
  assert.equal(
    projected.reply.aggregate.question?.answer,
    "Use the bounded path",
  );
  assert.equal("answer" in (projected.open.aggregate.question ?? {}), false);
  assert.equal(projected.settle.aggregate.dispatch.state, "failed");
  assert.deepEqual(projected.settle.aggregate.dispatch.failure, {
    code: "terminal_containment_unsupported",
    platform: "darwin",
  });
  assert.equal("failure" in projected.show.aggregate.dispatch, false);
});

void test("sorts mailboxes by owner kind even when protocol order is reversed", () => {
  const projected = projectOrchestrationAggregate(
    aggregate("active", undefined, "reversed"),
  );
  assert.deepEqual(
    projected.mailboxes.map((mailbox) => mailbox.owner.kind),
    ["dispatch", "run"],
  );
});

void test("keeps recovery fields needed to compose later mutations", () => {
  const created = projectRunCreateResult(createNew);
  assert.equal(created.receipt.commandId, "command_01");
  assert.equal(created.receipt.state, "succeeded");
  assert.equal(created.initialDelivery.deliveryId, "delivery_01");
  assert.equal(created.aggregate.dispatch.revision, "1");
  assert.equal(created.aggregate.mailboxes[0]?.revision, "1");
  const opened = projectQuestionOpenResult(openQuestion);
  assert.equal(opened.aggregate.question?.id, "question_01");
  assert.equal(opened.aggregate.question?.body, "Choose a path");
});

void test("meets typical and same-Maia byte budgets on the short 2-task fixture", () => {
  const cases = [
    {
      ceiling: 768,
      command: "run.show",
      compact: projectRunShowResult(showActive),
      fat: showActive,
    },
    {
      ceiling: 1024,
      command: "run.show",
      compact: projectRunShowResult(showQuestion),
      fat: showQuestion,
    },
    {
      ceiling: 1024,
      command: "run.create",
      compact: projectRunCreateResult(createNew),
      fat: createNew,
    },
    {
      ceiling: 1280,
      command: "run.question.open",
      compact: projectQuestionOpenResult(openQuestion),
      fat: openQuestion,
    },
    {
      ceiling: 1280,
      command: "run.question.reply",
      compact: projectQuestionReplyResult(replyQuestion),
      fat: replyQuestion,
    },
    {
      ceiling: 1024,
      command: "run.question.cancel",
      compact: projectQuestionCancelResult(cancelQuestion),
      fat: cancelQuestion,
    },
    {
      ceiling: 1280,
      command: "run.dispatch.settle-terminal",
      compact: projectDispatchSettleResult(settleFailed),
      fat: settleFailed,
    },
  ] as const;
  cases.forEach((item) => {
    const compactBytes = utf8Bytes(wrapCompact(item.compact));
    const fatBytes = utf8Bytes(wrapFat(item.command, item.fat));
    assert.equal(compactBytes <= item.ceiling, true, item.command);
    assert.equal(compactBytes <= HARD_COMPACT_BYTES, true, item.command);
    assert.equal(
      compactBytes <= Math.floor(fatBytes * 0.75),
      true,
      item.command,
    );
  });
  assert.equal(
    utf8Bytes(formatRunShow(projectRunShowResult(showActive))) <= 256,
    true,
  );
  assert.equal(
    utf8Bytes(formatRunCreate(projectRunCreateResult(createNew))) <= 256,
    true,
  );
});

void test("keeps a hostile 4096-byte Question body and stays under the hard bound", () => {
  const value = {
    aggregate: {
      ...aggregate("waiting-question", "open"),
      question: { ...question("open"), body: "b".repeat(4096) },
    },
    method: "run.show" as const,
  } as OrchestrationRunShowResult;
  const compact = projectRunShowResult(value);
  const compactOutput = wrapCompact(compact);
  const fatOutput = wrapFat("run.show", value);
  assert.equal(compact.aggregate.question?.body, "b".repeat(4096));
  assert.equal(utf8Bytes(compactOutput) < utf8Bytes(fatOutput), true);
  assert.equal(utf8Bytes(compactOutput) <= HARD_COMPACT_BYTES, true);
});

void test("omits 32 task objectives from compact show", () => {
  const fat = {
    ...aggregate(),
    tasks: Array.from({ length: 32 }, (_, index) => ({
      clientKey: `t${String(index)}`,
      createdAt: recordedAt,
      dependencyTaskIds: index === 0 ? [] : ["task_dispatch"],
      id: ["task_root", "task_dispatch", `task_${String(index)}`][
        Math.min(index, 2)
      ],
      objective: "o".repeat(1024),
      revision: "1",
      runId: "run_01",
      schemaVersion,
      state: index === 1 ? "active" : "pending",
      updatedAt: recordedAt,
      workspaceId: "workspace_01",
    })),
  } as OrchestrationAggregate;
  const compact = projectRunShowResult({
    aggregate: fat,
    method: "run.show",
  });
  assert.equal(compact.aggregate.taskCount, 32);
  assert.doesNotMatch(JSON.stringify(compact), /oooo|"objective"/u);
  assert.equal(utf8Bytes(wrapCompact(compact)) <= 768, true);
});

void test("sanitizes only human TSV subject and body while JSON stays lossless", () => {
  const compact = projectRunShowResult({
    aggregate: {
      ...aggregate("waiting-question", "open"),
      question: {
        ...question("open"),
        body: HOSTILE_SUBJECT,
        subject: HOSTILE_SUBJECT,
      },
    },
    method: "run.show",
  } as OrchestrationRunShowResult);
  assert.equal(compact.aggregate.question?.subject, HOSTILE_SUBJECT);
  assert.equal(compact.aggregate.question?.body, HOSTILE_SUBJECT);
  const human = formatRunShow(compact);
  const lines = human.trimEnd().split("\n");
  assert.equal(lines.length, 6);
  assert.equal(lines[4]?.includes("\t"), false);
  assert.equal(human.includes("\nforged"), false);
  assert.equal(human.includes(String.fromCodePoint(27)), false);
  assert.equal(human.includes(String.fromCodePoint(7)), false);
  assert.equal(human.includes(String.fromCodePoint(127)), false);
  assert.equal(human.includes(String.fromCodePoint(159)), false);
  assert.equal(human.includes(String.fromCodePoint(8232)), false);
  assert.equal(human.includes(String.fromCodePoint(8233)), false);
  assert.match(human, /Work/u);
  assert.equal(
    formatQuestionOpen(projectQuestionOpenResult(openQuestion)).split("\t")[0],
    "run.question.open",
  );
  assert.equal(
    formatQuestionCancel(projectQuestionCancelResult(cancelQuestion)).split(
      "\t",
    )[0],
    "run.question.cancel",
  );
});

const mailboxReceipt = {
  ...receipt("run.inbox.ack"),
  target: { id: "mailbox_dispatch", type: "orchestration-mailbox" },
};

const acknowledgedDispatch = {
  ...pendingDelivery,
  acknowledgedAt: recordedAt,
  acknowledgingActorId: "actor_local_user" as const,
  state: "acknowledged" as const,
};

const inboxAckDispatch = {
  delivery: acknowledgedDispatch,
  mailbox: aggregate().mailboxes[1],
  method: "run.inbox.ack" as const,
  receipt: mailboxReceipt,
} as OrchestrationInboxAckResult;

const inboxAckQuestion = {
  delivery: {
    ...questionDelivery,
    acknowledgedAt: recordedAt,
    acknowledgingActorId: "actor_local_user" as const,
    state: "acknowledged" as const,
  },
  mailbox: aggregate().mailboxes[0],
  method: "run.inbox.ack" as const,
  receipt: {
    ...mailboxReceipt,
    target: { id: "mailbox_run", type: "orchestration-mailbox" },
  },
} as OrchestrationInboxAckResult;

void test("projects alphabetical compact inbox ack without body or protocol wrapper", () => {
  const compact = projectInboxAckResult(inboxAckDispatch);
  const question = projectInboxAckResult(inboxAckQuestion);
  assert.deepEqual(Object.keys(compact), [
    "command",
    "delivery",
    "mailboxId",
    "mailboxRevision",
    "owner",
    "receipt",
    "runId",
  ]);
  assertAlphabetical(compact);
  assertAlphabetical(question);
  assert.equal("body" in compact.delivery, false);
  assert.equal("questionId" in compact.delivery, false);
  assert.equal(question.delivery.questionId, "question_01");
  assert.doesNotMatch(
    JSON.stringify(compact),
    /schemaVersion|method|contentBytes|deliveryCount|headSequence|createdAt|updatedAt|attemptCount|acknowledgedAt|digest|actorId|eventCursor/u,
  );
  assert.equal(compact.mailboxRevision, "1");
  assert.equal(compact.receipt.commandId, "command_01");
  assert.deepEqual(compact.receipt.target, {
    id: "mailbox_dispatch",
    type: "orchestration-mailbox",
  });
});

void test("meets same-Maia and typical receipt budgets for compact inbox ack", () => {
  const compact = projectInboxAckResult(inboxAckDispatch);
  const compactBytes = utf8Bytes(wrapCompact(compact));
  const fatBytes = utf8Bytes(wrapFat("run.inbox.ack", inboxAckDispatch));
  assert.equal(compactBytes <= 768, true);
  assert.equal(compactBytes <= HARD_COMPACT_BYTES, true);
  assert.equal(compactBytes <= Math.floor(fatBytes * 0.75), true);
  const hostile = projectInboxAckResult({
    ...inboxAckDispatch,
    delivery: {
      ...acknowledgedDispatch,
      message: { ...message, body: "x".repeat(4096), subject: HOSTILE_SUBJECT },
    },
  });
  assert.equal(hostile.delivery.subject, HOSTILE_SUBJECT);
  assert.equal("body" in hostile.delivery, false);
  const human = formatInboxAck(hostile);
  assert.equal(human.split("\n")[0]?.split("\t")[0], "run.inbox.ack");
  assert.equal(human.includes("\t\n"), false);
  assert.equal(human.includes(String.fromCodePoint(27)), false);
  assert.match(human, /Work/u);
  assert.equal(
    utf8Bytes(formatInboxAck(compact)),
    utf8Bytes(
      "run.inbox.ack\tcommand_01\trun_01\tdispatch\tdispatch_01\t1\tsucceeded\ndelivery_01\t1\tdispatch\tWork\n",
    ),
  );
});
