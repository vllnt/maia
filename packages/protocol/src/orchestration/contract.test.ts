import { Buffer } from "node:buffer";

import { describe, expect, it } from "vitest";

import { COMMAND_RECEIPT_SCHEMA_VERSION } from "../command-receipt/index.js";
import {
  localNodeRequestChannel,
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import { orchestrationAggregateSchema } from "./aggregate-contract.js";
import {
  orchestrationDeliverySchema,
  orchestrationDispatchSchema,
  orchestrationDispatchSettleTerminalResultSchema,
  orchestrationDispatchShowParametersSchema,
  orchestrationDispatchShowResultSchema,
  orchestrationInboxAckResultSchema,
  orchestrationInboxCheckResultSchema,
  orchestrationMailboxSchema,
  orchestrationMessageSchema,
  orchestrationQuestionCancelResultSchema,
  orchestrationQuestionOpenResultSchema,
  orchestrationQuestionReplyResultSchema,
  orchestrationQuestionSchema,
  orchestrationRunCreateResultSchema,
  orchestrationRunListParametersSchema,
  orchestrationRunListResultSchema,
  orchestrationTaskListParametersSchema,
  orchestrationTaskListResultSchema,
  orchestrationTaskShowParametersSchema,
  orchestrationTaskShowResultSchema,
} from "./contract.js";
import {
  MAX_ORCHESTRATION_DISPATCH_SHOW_RESULT_BYTES,
  MAX_ORCHESTRATION_TASK_LIST_RESULT_BYTES,
  MAX_ORCHESTRATION_TASK_SHOW_RESULT_BYTES,
} from "./policy.js";
import {
  ORCHESTRATION_MESSAGE_SCHEMA_VERSION,
  ORCHESTRATION_SCHEMA_VERSION,
} from "./version.js";

const recordedAt = "2026-08-11T20:00:00.000Z";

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
  schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
  state,
  subject: "Decision",
  taskId: "task_dispatch",
  updatedAt: recordedAt,
});

const aggregate = (
  state: "active" | "failed" | "waiting-question" = "active",
  questionState?: "answered" | "cancelled" | "open",
) => ({
  attempt: {
    createdAt: recordedAt,
    id: "attempt_01",
    ordinal: 1,
    revision: "1",
    runId: "run_01",
    schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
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
            code: "terminal_containment_unsupported",
            platform: "darwin",
          },
        }
      : {}),
    id: "dispatch_01",
    revision: "1",
    runId: "run_01",
    schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
    state,
    taskId: "task_dispatch",
    terminalId: "terminal_01",
    updatedAt: recordedAt,
  },
  mailboxes: [
    {
      contentBytes: "0",
      createdAt: recordedAt,
      deliveryCount: "0",
      headSequence: "0",
      id: "mailbox_run",
      owner: { id: "run_01", kind: "run" },
      revision: "1",
      runId: "run_01",
      schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
      updatedAt: recordedAt,
    },
    {
      contentBytes: "0",
      createdAt: recordedAt,
      deliveryCount: "0",
      headSequence: "0",
      id: "mailbox_dispatch",
      owner: { id: "dispatch_01", kind: "dispatch" },
      revision: "1",
      runId: "run_01",
      schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
      updatedAt: recordedAt,
    },
  ],
  ...(questionState === undefined ? {} : { question: question(questionState) }),
  run: {
    coordinator: { actorId: "actor_local_user", epoch: 1 },
    createdAt: recordedAt,
    dispatchTaskId: "task_dispatch",
    id: "run_01",
    revision: "1",
    rootTaskId: "task_root",
    schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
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
      schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
      state: state === "failed" ? "failed" : "pending",
      updatedAt: recordedAt,
      workspaceId: "workspace_01",
    },
    {
      clientKey: "dispatch",
      createdAt: recordedAt,
      dependencyTaskIds: [],
      id: "task_dispatch",
      objective: "Execute",
      revision: "1",
      runId: "run_01",
      schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
      state,
      updatedAt: recordedAt,
      workspaceId: "workspace_01",
    },
  ],
});

const message = {
  body: "Dispatch work",
  createdAt: recordedAt,
  digest: "0".repeat(64),
  id: "message_01",
  recipient: { id: "dispatch_01", kind: "dispatch" },
  runId: "run_01",
  schemaVersion: ORCHESTRATION_MESSAGE_SCHEMA_VERSION,
  sender: {
    actorId: "actor_local_user",
    kind: "run-coordinator",
    runId: "run_01",
  },
  subject: "Work",
  type: "dispatch",
} as const;

const pendingDelivery = {
  attemptCount: 0,
  createdAt: recordedAt,
  id: "delivery_01",
  mailboxId: "mailbox_dispatch",
  message,
  sequence: "1",
  state: "pending",
} as const;

const acknowledgedDelivery = {
  ...pendingDelivery,
  acknowledgedAt: recordedAt,
  acknowledgingActorId: "actor_local_user",
  state: "acknowledged",
} as const;

const questionDelivery = {
  ...pendingDelivery,
  id: "delivery_question",
  mailboxId: "mailbox_run",
  message: {
    ...message,
    id: "message_question_delivery",
    questionId: "question_01",
    recipient: { id: "run_01", kind: "run" },
    type: "question",
  },
} as const;

const replyDelivery = {
  ...pendingDelivery,
  id: "delivery_reply",
  message: {
    ...message,
    id: "message_reply_delivery",
    questionId: "question_01",
    type: "reply",
  },
} as const;

const settlementDelivery = {
  ...pendingDelivery,
  id: "delivery_settlement",
  mailboxId: "mailbox_run",
  message: {
    ...message,
    id: "message_settlement_delivery",
    recipient: { id: "run_01", kind: "run" },
    type: "dispatch-settled",
  },
} as const;

const receipt = (
  method: string,
  targetType: "orchestration-mailbox" | "orchestration-run",
  targetId: string,
) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: recordedAt,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: COMMAND_RECEIPT_SCHEMA_VERSION,
  state: "succeeded",
  target: { id: targetId, type: targetType },
  updatedAt: recordedAt,
});

describe("orchestration discriminated wire state", () => {
  it("accepts exact Dispatch, Delivery, and Question variants", () => {
    expect(
      orchestrationDispatchSchema.safeParse(aggregate().dispatch).success,
    ).toBe(true);
    expect(
      orchestrationDispatchSchema.safeParse(aggregate("failed").dispatch)
        .success,
    ).toBe(true);
    expect(orchestrationDeliverySchema.safeParse(pendingDelivery).success).toBe(
      true,
    );
    expect(
      orchestrationDeliverySchema.safeParse(acknowledgedDelivery).success,
    ).toBe(true);
    expect(
      orchestrationQuestionSchema.safeParse(question("open")).success,
    ).toBe(true);
    expect(
      orchestrationQuestionSchema.safeParse(question("answered")).success,
    ).toBe(true);
    expect(
      orchestrationQuestionSchema.safeParse(question("cancelled")).success,
    ).toBe(true);
    expect(
      [
        message,
        questionDelivery.message,
        replyDelivery.message,
        settlementDelivery.message,
      ].map((value) => orchestrationMessageSchema.safeParse(value).success),
    ).toEqual([true, true, true, true]);
  });

  it.each([
    {
      ...aggregate().dispatch,
      failure: { code: "platform_unsupported", platform: "win32" },
    },
    { ...aggregate("failed").dispatch, failure: undefined },
  ])("rejects an impossible Dispatch variant", (value) => {
    expect(orchestrationDispatchSchema.safeParse(value).success).toBe(false);
  });

  it.each([
    { ...pendingDelivery, acknowledgedAt: recordedAt },
    {
      ...acknowledgedDelivery,
      acknowledgingActorId: undefined,
    },
  ])("rejects an impossible Delivery variant", (value) => {
    expect(orchestrationDeliverySchema.safeParse(value).success).toBe(false);
  });

  it.each([
    { ...question("open"), answer: "invalid", replyMessageId: "message_reply" },
    { ...question("answered"), replyMessageId: undefined },
    { ...question("cancelled"), answer: "invalid" },
  ])("rejects an impossible Question variant", (value) => {
    expect(orchestrationQuestionSchema.safeParse(value).success).toBe(false);
  });

  it.each([
    {
      ...message,
      sender: { ...message.sender, runId: "run_other" },
    },
    { ...message, questionId: "question_01" },
    { ...questionDelivery.message, questionId: undefined },
    {
      ...questionDelivery.message,
      recipient: { id: "run_other", kind: "run" },
    },
    { ...replyDelivery.message, questionId: undefined },
    { ...settlementDelivery.message, questionId: "question_01" },
  ])("rejects an impossible Message correlation", (value) => {
    expect(orchestrationMessageSchema.safeParse(value).success).toBe(false);
  });

  it("rejects a run Mailbox owned by a different Run identity", () => {
    expect(
      orchestrationMailboxSchema.safeParse({
        ...aggregate().mailboxes[0],
        owner: { id: "run_other", kind: "run" },
      }).success,
    ).toBe(false);
  });
});

describe("orchestration Run list page", () => {
  it("accepts a bounded same-workspace page and optional cursor", () => {
    expect(
      orchestrationRunListParametersSchema.safeParse({
        afterCursor: "0",
        extra: true,
        limit: 2,
        workspaceId: "workspace_01",
      }).success,
    ).toBe(false);
    expect(
      orchestrationRunListParametersSchema.safeParse({
        afterCursor: "0",
        limit: 101,
        workspaceId: "workspace_01",
      }).success,
    ).toBe(false);
    expect(
      orchestrationRunListResultSchema.safeParse({
        items: [aggregate().run],
        method: "run.list",
        nextCursor: "2",
      }).success,
    ).toBe(true);
    expect(
      orchestrationRunListResultSchema.safeParse({
        items: [aggregate().run],
        method: "run.list",
      }).success,
    ).toBe(true);
  });

  it("rejects mixed-workspace list items and excess properties", () => {
    expect(
      orchestrationRunListResultSchema.safeParse({
        items: [
          aggregate().run,
          { ...aggregate().run, id: "run_02", workspaceId: "workspace_02" },
        ],
        method: "run.list",
      }).success,
    ).toBe(false);
    expect(
      orchestrationRunListResultSchema.safeParse({
        items: [aggregate().run],
        method: "run.list",
        sender: { kind: "run-coordinator" },
      }).success,
    ).toBe(false);
  });
});

const taskSummary = (task: ReturnType<typeof aggregate>["tasks"][number]) => {
  const { objective, ...summary } = task;
  expect(objective.length).toBeGreaterThan(0);
  return summary;
};

const aggregateTasks = () => {
  const [root, leaf] = aggregate().tasks;
  if (root === undefined || leaf === undefined) {
    throw new Error("The fixture Task page is incomplete.");
  }
  return { leaf, root } as const;
};

describe("orchestration Task list page", () => {
  it("accepts a bounded same-run page and omits the cursor on the last page", () => {
    const { leaf, root } = aggregateTasks();
    const firstPage = orchestrationTaskListResultSchema.parse({
      items: [taskSummary(root)],
      method: "run.task.list",
      nextCursor: "1",
      runId: "run_01",
    });
    expect(firstPage.items.map((task) => task.id)).toEqual(["task_root"]);
    expect(firstPage.nextCursor).toBe("1");
    expect(
      orchestrationTaskListResultSchema.safeParse({
        items: [taskSummary(root), taskSummary(leaf)],
        method: "run.task.list",
        runId: "run_01",
      }).success,
    ).toBe(true);
  });

  it("rejects excess properties, limit 33, objectives, and mixed-run items", () => {
    const { leaf, root } = aggregateTasks();
    expect(
      orchestrationTaskListParametersSchema.safeParse({
        afterCursor: "0",
        extra: true,
        limit: 32,
        runId: "run_01",
      }).success,
    ).toBe(false);
    expect(
      orchestrationTaskListParametersSchema.safeParse({
        afterCursor: "0",
        limit: 33,
        runId: "run_01",
      }).success,
    ).toBe(false);
    expect(
      orchestrationTaskListResultSchema.safeParse({
        items: [{ ...taskSummary(root), objective: "Coordinate" }],
        method: "run.task.list",
        runId: "run_01",
      }).success,
    ).toBe(false);
    expect(
      orchestrationTaskListResultSchema.safeParse({
        items: [taskSummary(root), { ...taskSummary(leaf), runId: "run_02" }],
        method: "run.task.list",
        runId: "run_01",
      }).success,
    ).toBe(false);
    expect(
      orchestrationTaskListResultSchema.safeParse({
        items: [taskSummary(root)],
        method: "run.task.list",
        runId: "run_01",
        sender: { kind: "run-coordinator" },
      }).success,
    ).toBe(false);
  });

  it("honors the 64 KiB encoded Task list bound", () => {
    expect(MAX_ORCHESTRATION_TASK_LIST_RESULT_BYTES).toBe(64 * 1024);
    const { leaf, root } = aggregateTasks();
    const accepted = orchestrationTaskListResultSchema.parse({
      items: [taskSummary(root), taskSummary(leaf)],
      method: "run.task.list",
      runId: "run_01",
    });
    expect(
      Buffer.byteLength(JSON.stringify(accepted), "utf8"),
    ).toBeLessThanOrEqual(MAX_ORCHESTRATION_TASK_LIST_RESULT_BYTES);
    const hostileItems = Array.from({ length: 32 }, (_, index) => ({
      ...taskSummary(root),
      clientKey: `task${String(index).padStart(2, "0")}`,
      id: `task_${String(index).padStart(2, "0")}`,
      objective: "o".repeat(4096),
    }));
    expect(
      Buffer.byteLength(
        JSON.stringify({
          items: hostileItems,
          method: "run.task.list",
          runId: "run_01",
        }),
        "utf8",
      ),
    ).toBeGreaterThan(MAX_ORCHESTRATION_TASK_LIST_RESULT_BYTES);
    expect(
      orchestrationTaskListResultSchema.safeParse({
        items: hostileItems,
        method: "run.task.list",
        runId: "run_01",
      }).success,
    ).toBe(false);
  });
});

const shownTask = () => {
  const task = aggregate().tasks[0];
  if (task === undefined) {
    throw new Error("The fixture Task is incomplete.");
  }
  return task;
};

describe("orchestration Task show", () => {
  it("accepts a matching Task show result and rejects mismatched IDs", () => {
    const task = shownTask();
    const accepted = orchestrationTaskShowResultSchema.parse({
      method: "run.task.show",
      runId: "run_01",
      task,
      taskId: "task_root",
    });
    expect(accepted.task.runId).toBe("run_01");
    expect(accepted.task.id).toBe("task_root");
    expect(accepted.task.objective).toBe("Coordinate");
    expect(
      orchestrationTaskShowParametersSchema.safeParse({
        extra: true,
        runId: "run_01",
        taskId: "task_root",
      }).success,
    ).toBe(false);
    expect(
      orchestrationTaskShowParametersSchema.safeParse({
        taskId: "task_root",
      }).success,
    ).toBe(false);
    expect(
      orchestrationTaskShowParametersSchema.safeParse({
        runId: "run_01",
      }).success,
    ).toBe(false);
    expect(
      orchestrationTaskShowResultSchema.safeParse({
        method: "run.task.show",
        runId: "run_02",
        task,
        taskId: "task_root",
      }).success,
    ).toBe(false);
    expect(
      orchestrationTaskShowResultSchema.safeParse({
        method: "run.task.show",
        runId: "run_01",
        task,
        taskId: "task_dispatch",
      }).success,
    ).toBe(false);
  });

  it("rejects a result without a valid objective or with protocol-only noise", () => {
    const task = shownTask();
    const { objective: _objective, ...withoutObjective } = task;
    expect(
      orchestrationTaskShowResultSchema.safeParse({
        method: "run.task.show",
        runId: "run_01",
        task: withoutObjective,
        taskId: "task_root",
      }).success,
    ).toBe(false);
    expect(
      orchestrationTaskShowResultSchema.safeParse({
        method: "run.task.show",
        runId: "run_01",
        task: { ...task, objective: "" },
        taskId: "task_root",
      }).success,
    ).toBe(false);
    expect(
      orchestrationTaskShowResultSchema.safeParse({
        method: "run.task.show",
        runId: "run_01",
        task: { ...task, objective: "o".repeat(4097) },
        taskId: "task_root",
      }).success,
    ).toBe(false);
    expect(
      orchestrationTaskShowResultSchema.safeParse({
        method: "run.task.show",
        runId: "run_01",
        sender: { kind: "run-coordinator" },
        task,
        taskId: "task_root",
      }).success,
    ).toBe(false);
    expect(
      orchestrationTaskShowResultSchema.safeParse({
        mailbox: { id: "mailbox_run" },
        method: "run.task.show",
        runId: "run_01",
        task,
        taskId: "task_root",
      }).success,
    ).toBe(false);
    expect(
      orchestrationTaskShowResultSchema.safeParse({
        dispatch: { id: "dispatch_01" },
        method: "run.task.show",
        runId: "run_01",
        task,
        taskId: "task_root",
      }).success,
    ).toBe(false);
  });

  it("joins the ordinary request and success unions", () => {
    const request = localNodeRequestPayloadSchema.parse({
      method: "run.task.show",
      parameters: { runId: "run_01", taskId: "task_root" },
    });
    expect(request).toEqual({
      method: "run.task.show",
      parameters: { runId: "run_01", taskId: "task_root" },
    });
    expect(localNodeRequestChannel(request)).toBe("ordinary");
    const result = localNodeSuccessResultSchema.parse({
      method: "run.task.show",
      runId: "run_01",
      task: shownTask(),
      taskId: "task_root",
    });
    expect(result.method).toBe("run.task.show");
  });

  it("honors the 64 KiB encoded Task show bound", () => {
    expect(MAX_ORCHESTRATION_TASK_SHOW_RESULT_BYTES).toBe(64 * 1024);
    const accepted = orchestrationTaskShowResultSchema.parse({
      method: "run.task.show",
      runId: "run_01",
      task: shownTask(),
      taskId: "task_root",
    });
    expect(
      Buffer.byteLength(JSON.stringify(accepted), "utf8"),
    ).toBeLessThanOrEqual(MAX_ORCHESTRATION_TASK_SHOW_RESULT_BYTES);
    expect(
      Buffer.byteLength(
        JSON.stringify({
          method: "run.task.show",
          padding: "x".repeat(MAX_ORCHESTRATION_TASK_SHOW_RESULT_BYTES),
          runId: "run_01",
          task: shownTask(),
          taskId: "task_root",
        }),
        "utf8",
      ),
    ).toBeGreaterThan(MAX_ORCHESTRATION_TASK_SHOW_RESULT_BYTES);
  });
});

const shownDispatch = (
  state: "active" | "failed" | "waiting-question" = "active",
) => aggregate(state).dispatch;

describe("orchestration Dispatch show", () => {
  it("accepts a matching Dispatch show result and rejects mismatched IDs", () => {
    const dispatch = shownDispatch();
    const accepted = orchestrationDispatchShowResultSchema.parse({
      dispatch,
      method: "run.dispatch.show",
      runId: "run_01",
    });
    expect(accepted.dispatch.runId).toBe("run_01");
    expect(accepted.dispatch.id).toBe("dispatch_01");
    expect(accepted.dispatch.state).toBe("active");
    expect("failure" in accepted.dispatch).toBe(false);
    expect(
      orchestrationDispatchShowParametersSchema.safeParse({
        extra: true,
        runId: "run_01",
      }).success,
    ).toBe(false);
    expect(
      orchestrationDispatchShowParametersSchema.safeParse({}).success,
    ).toBe(false);
    expect(
      orchestrationDispatchShowResultSchema.safeParse({
        dispatch,
        method: "run.dispatch.show",
        runId: "run_02",
      }).success,
    ).toBe(false);
  });

  it("accepts the failed variant and rejects invalid failure pairing", () => {
    const failed = shownDispatch("failed");
    expect(
      orchestrationDispatchShowResultSchema.safeParse({
        dispatch: failed,
        method: "run.dispatch.show",
        runId: "run_01",
      }).success,
    ).toBe(true);
    const { failure: _failure, ...failedWithoutFailure } = failed;
    expect(
      orchestrationDispatchShowResultSchema.safeParse({
        dispatch: failedWithoutFailure,
        method: "run.dispatch.show",
        runId: "run_01",
      }).success,
    ).toBe(false);
    expect(
      orchestrationDispatchShowResultSchema.safeParse({
        dispatch: {
          ...shownDispatch(),
          failure: {
            code: "terminal_containment_unsupported",
            platform: "darwin",
          },
        },
        method: "run.dispatch.show",
        runId: "run_01",
      }).success,
    ).toBe(false);
  });

  it("rejects a result with protocol-only or host-local noise", () => {
    const dispatch = shownDispatch();
    expect(
      orchestrationDispatchShowResultSchema.safeParse({
        dispatch,
        method: "run.dispatch.show",
        runId: "run_01",
        sender: { kind: "run-coordinator" },
      }).success,
    ).toBe(false);
    expect(
      orchestrationDispatchShowResultSchema.safeParse({
        dispatch,
        mailbox: { id: "mailbox_dispatch" },
        method: "run.dispatch.show",
        runId: "run_01",
      }).success,
    ).toBe(false);
    expect(
      orchestrationDispatchShowResultSchema.safeParse({
        dispatch,
        method: "run.dispatch.show",
        runId: "run_01",
        task: { objective: "Coordinate" },
      }).success,
    ).toBe(false);
    expect(
      orchestrationDispatchShowResultSchema.safeParse({
        dispatch,
        method: "run.dispatch.show",
        question: { id: "question_01" },
        runId: "run_01",
      }).success,
    ).toBe(false);
    expect(
      orchestrationDispatchShowResultSchema.safeParse({
        assigneeHandle: "term_host",
        dispatch,
        method: "run.dispatch.show",
        runId: "run_01",
      }).success,
    ).toBe(false);
    expect(
      orchestrationDispatchShowResultSchema.safeParse({
        dispatch,
        method: "run.dispatch.show",
        preamble: "injected",
        runId: "run_01",
      }).success,
    ).toBe(false);
  });

  it("joins the ordinary request and success unions", () => {
    const request = localNodeRequestPayloadSchema.parse({
      method: "run.dispatch.show",
      parameters: { runId: "run_01" },
    });
    expect(request).toEqual({
      method: "run.dispatch.show",
      parameters: { runId: "run_01" },
    });
    expect(localNodeRequestChannel(request)).toBe("ordinary");
    const result = localNodeSuccessResultSchema.parse({
      dispatch: shownDispatch(),
      method: "run.dispatch.show",
      runId: "run_01",
    });
    expect(result.method).toBe("run.dispatch.show");
  });

  it("honors the 64 KiB encoded Dispatch show bound", () => {
    expect(MAX_ORCHESTRATION_DISPATCH_SHOW_RESULT_BYTES).toBe(64 * 1024);
    const accepted = orchestrationDispatchShowResultSchema.parse({
      dispatch: shownDispatch(),
      method: "run.dispatch.show",
      runId: "run_01",
    });
    expect(
      Buffer.byteLength(JSON.stringify(accepted), "utf8"),
    ).toBeLessThanOrEqual(MAX_ORCHESTRATION_DISPATCH_SHOW_RESULT_BYTES);
    expect(
      Buffer.byteLength(
        JSON.stringify({
          dispatch: shownDispatch(),
          method: "run.dispatch.show",
          padding: "x".repeat(MAX_ORCHESTRATION_DISPATCH_SHOW_RESULT_BYTES),
          runId: "run_01",
        }),
        "utf8",
      ),
    ).toBeGreaterThan(MAX_ORCHESTRATION_DISPATCH_SHOW_RESULT_BYTES);
  });
});

describe("orchestration operation-specific Delivery state", () => {
  it("requires pending check items and an acknowledged ack result", () => {
    const mailbox = aggregate().mailboxes[1];
    expect(
      orchestrationInboxCheckResultSchema.safeParse({
        items: [pendingDelivery],
        mailbox,
        method: "run.inbox.check",
      }).success,
    ).toBe(true);
    expect(
      orchestrationInboxAckResultSchema.safeParse({
        delivery: acknowledgedDelivery,
        mailbox,
        method: "run.inbox.ack",
        receipt: receipt(
          "run.inbox.ack",
          "orchestration-mailbox",
          "mailbox_dispatch",
        ),
      }).success,
    ).toBe(true);
    expect(
      orchestrationInboxCheckResultSchema.safeParse({
        items: [acknowledgedDelivery],
        mailbox,
        method: "run.inbox.check",
      }).success,
    ).toBe(false);
    expect(
      orchestrationInboxAckResultSchema.safeParse({
        delivery: pendingDelivery,
        mailbox,
        method: "run.inbox.ack",
        receipt: receipt(
          "run.inbox.ack",
          "orchestration-mailbox",
          "mailbox_dispatch",
        ),
      }).success,
    ).toBe(false);
  });

  it.each([
    { ...pendingDelivery, mailboxId: "mailbox_other" },
    {
      ...pendingDelivery,
      message: {
        ...message,
        recipient: { id: "dispatch_other", kind: "dispatch" },
      },
    },
    {
      ...pendingDelivery,
      message: {
        ...message,
        runId: "run_other",
        sender: { ...message.sender, runId: "run_other" },
      },
    },
  ])("rejects a check Delivery outside its Mailbox", (delivery) => {
    expect(
      orchestrationInboxCheckResultSchema.safeParse({
        items: [delivery],
        mailbox: aggregate().mailboxes[1],
        method: "run.inbox.check",
      }).success,
    ).toBe(false);
  });

  it.each([
    receipt("run.create", "orchestration-mailbox", "mailbox_dispatch"),
    {
      ...receipt("run.inbox.ack", "orchestration-mailbox", "mailbox_dispatch"),
      actorId: "actor_other",
    },
    receipt("run.inbox.ack", "orchestration-run", "run_01"),
    receipt("run.inbox.ack", "orchestration-mailbox", "mailbox_other"),
  ])("rejects an acknowledgement receipt with a false source", (value) => {
    expect(
      orchestrationInboxAckResultSchema.safeParse({
        delivery: acknowledgedDelivery,
        mailbox: aggregate().mailboxes[1],
        method: "run.inbox.ack",
        receipt: value,
      }).success,
    ).toBe(false);
  });

  it("requires open/reply Delivery and forbids cancel Delivery", () => {
    expect(
      orchestrationQuestionOpenResultSchema.safeParse({
        aggregate: aggregate("waiting-question", "open"),
        delivery: questionDelivery,
        method: "run.question.open",
        receipt: receipt("run.question.open", "orchestration-run", "run_01"),
      }).success,
    ).toBe(true);
    expect(
      orchestrationQuestionReplyResultSchema.safeParse({
        aggregate: aggregate("active", "answered"),
        delivery: replyDelivery,
        method: "run.question.reply",
        receipt: receipt("run.question.reply", "orchestration-run", "run_01"),
      }).success,
    ).toBe(true);
    expect(
      orchestrationQuestionCancelResultSchema.safeParse({
        aggregate: aggregate("active", "cancelled"),
        method: "run.question.cancel",
        receipt: receipt("run.question.cancel", "orchestration-run", "run_01"),
      }).success,
    ).toBe(true);
    expect(
      orchestrationQuestionOpenResultSchema.safeParse({
        aggregate: aggregate("waiting-question", "open"),
        method: "run.question.open",
        receipt: receipt("run.question.open", "orchestration-run", "run_01"),
      }).success,
    ).toBe(false);
    expect(
      orchestrationQuestionReplyResultSchema.safeParse({
        aggregate: aggregate("active", "answered"),
        method: "run.question.reply",
        receipt: receipt("run.question.reply", "orchestration-run", "run_01"),
      }).success,
    ).toBe(false);
    expect(
      orchestrationQuestionCancelResultSchema.safeParse({
        aggregate: aggregate("active", "cancelled"),
        delivery: pendingDelivery,
        method: "run.question.cancel",
        receipt: receipt("run.question.cancel", "orchestration-run", "run_01"),
      }).success,
    ).toBe(false);
  });
});

describe("orchestration result correlations", () => {
  it("accepts exact operation Delivery and receipt correlations", () => {
    expect(
      orchestrationRunCreateResultSchema.safeParse({
        aggregate: aggregate(),
        delivery: "new",
        initialDelivery: pendingDelivery,
        method: "run.create",
        receipt: receipt("run.create", "orchestration-run", "run_01"),
      }).success,
    ).toBe(true);
    expect(
      orchestrationDispatchSettleTerminalResultSchema.safeParse({
        aggregate: aggregate("failed"),
        delivery: settlementDelivery,
        method: "run.dispatch.settle-terminal",
        receipt: receipt(
          "run.dispatch.settle-terminal",
          "orchestration-run",
          "run_01",
        ),
      }).success,
    ).toBe(true);
  });

  it.each([
    {
      aggregate: aggregate(),
      delivery: "new",
      initialDelivery: replyDelivery,
      method: "run.create",
      receipt: receipt("run.create", "orchestration-run", "run_01"),
      schema: orchestrationRunCreateResultSchema,
    },
    {
      aggregate: aggregate("waiting-question", "open"),
      delivery: settlementDelivery,
      method: "run.question.open",
      receipt: receipt("run.question.open", "orchestration-run", "run_01"),
      schema: orchestrationQuestionOpenResultSchema,
    },
    {
      aggregate: aggregate("active", "answered"),
      delivery: pendingDelivery,
      method: "run.question.reply",
      receipt: receipt("run.question.reply", "orchestration-run", "run_01"),
      schema: orchestrationQuestionReplyResultSchema,
    },
    {
      aggregate: aggregate("failed"),
      delivery: questionDelivery,
      method: "run.dispatch.settle-terminal",
      receipt: receipt(
        "run.dispatch.settle-terminal",
        "orchestration-run",
        "run_01",
      ),
      schema: orchestrationDispatchSettleTerminalResultSchema,
    },
  ])("rejects another valid Delivery from the same Mailbox", (value) => {
    const { schema, ...input } = value;
    expect(schema.safeParse(input).success).toBe(false);
  });

  it.each([
    receipt("run.question.open", "orchestration-run", "run_01"),
    {
      ...receipt("run.question.cancel", "orchestration-run", "run_01"),
      actorId: "actor_other",
    },
    receipt("run.question.cancel", "orchestration-mailbox", "mailbox_run"),
    receipt("run.question.cancel", "orchestration-run", "run_other"),
  ])("rejects a cancel receipt with a false source", (value) => {
    expect(
      orchestrationQuestionCancelResultSchema.safeParse({
        aggregate: aggregate("active", "cancelled"),
        method: "run.question.cancel",
        receipt: value,
      }).success,
    ).toBe(false);
  });
});

describe("orchestration aggregate topology", () => {
  it("accepts active, waiting, and failed local-v1 topology", () => {
    expect(orchestrationAggregateSchema.safeParse(aggregate()).success).toBe(
      true,
    );
    expect(
      orchestrationAggregateSchema.safeParse(
        aggregate("waiting-question", "open"),
      ).success,
    ).toBe(true);
    expect(
      orchestrationAggregateSchema.safeParse(aggregate("failed", "answered"))
        .success,
    ).toBe(true);
    const singleTask = aggregate();
    singleTask.run.rootTaskId = singleTask.run.dispatchTaskId;
    singleTask.tasks.splice(0, 1);
    expect(orchestrationAggregateSchema.safeParse(singleTask).success).toBe(
      true,
    );
  });

  it.each([
    (() => {
      const value = aggregate();
      value.attempt.state = "waiting-question";
      return value;
    })(),
    aggregate("waiting-question"),
    aggregate("active", "open"),
    (() => {
      const value = aggregate("failed");
      const rootTask = value.tasks[0];
      if (rootTask !== undefined) rootTask.state = "pending";
      return value;
    })(),
    (() => {
      const value = aggregate();
      value.dispatch.taskId = "task_root";
      return value;
    })(),
    (() => {
      const value = aggregate();
      const dispatchMailbox = value.mailboxes[1];
      if (dispatchMailbox !== undefined) {
        dispatchMailbox.owner.id = "dispatch_wrong";
      }
      return value;
    })(),
    (() => {
      const value = aggregate();
      const rootTask = value.tasks[0];
      const dispatchTask = value.tasks[1];
      if (rootTask !== undefined && dispatchTask !== undefined) {
        rootTask.id = dispatchTask.id;
      }
      return value;
    })(),
    (() => {
      const value = aggregate();
      const rootTask = value.tasks[0];
      const dispatchTask = value.tasks[1];
      if (rootTask !== undefined && dispatchTask !== undefined) {
        rootTask.clientKey = dispatchTask.clientKey;
      }
      return value;
    })(),
    (() => {
      const value = aggregate();
      const runMailbox = value.mailboxes[0];
      const dispatchMailbox = value.mailboxes[1];
      if (runMailbox !== undefined && dispatchMailbox !== undefined) {
        runMailbox.id = dispatchMailbox.id;
      }
      return value;
    })(),
  ])("rejects an impossible aggregate topology", (value) => {
    expect(orchestrationAggregateSchema.safeParse(value).success).toBe(false);
  });
});
