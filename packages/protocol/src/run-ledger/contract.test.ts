import { describe, expect, it } from "vitest";

import {
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "../command-receipt/index.js";
import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/index.js";
import {
  LOCAL_NODE_METHOD_EXPOSURE,
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  RUN_LEDGER_ERROR_CODES,
  runLedgerCreateParametersSchema as create,
  runLedgerCreateResultSchema as createResult,
  runLedgerListParametersSchema as list,
  runLedgerListResultSchema as listResult,
  runLedgerRunSchema,
  runLedgerTaskDispatchParametersSchema as dispatch,
  runLedgerTaskDispatchResultSchema as dispatchResult,
  runLedgerTaskListParametersSchema as taskList,
  runLedgerTaskListResultSchema as taskListResult,
  runLedgerTaskSchema,
  runLedgerTaskSettleParametersSchema as settle,
  runLedgerTaskSettleResultSchema as settleResult,
  runLedgerTaskShowParametersSchema as taskShow,
  runLedgerTaskSummarySchema,
} from "./contract.js";

const at = "2026-10-02T12:00:00.000Z";
const run = {
  createdAt: at,
  id: "run_01",
  schemaVersion: "maia.run-ledger/v1",
  state: "open",
  taskCounts: { active: 0, blocked: 1, ready: 1, stopped: 0, succeeded: 0 },
  workspaceId: "workspace_01",
} as const;
const task = {
  clientKey: "build",
  createdAt: at,
  dependencyTaskIds: [],
  dispatches: [],
  failedDispatches: 0,
  id: "task_01",
  revision: "1",
  runId: "run_01",
  schemaVersion: "maia.run-ledger/v1",
  state: "ready",
  updatedAt: at,
} as const;
const activeDispatch = {
  createdAt: at,
  id: "dispatch_01",
  ordinal: 1,
  sessionId: "session_01",
  state: "active",
  turnId: "turn_01",
  updatedAt: at,
} as const;
const failedDispatch = (ordinal: number) => ({
  ...activeDispatch,
  id: `dispatch_0${String(ordinal)}`,
  ordinal,
  settledTurnId: `turn_0${String(ordinal)}`,
  state: "failed",
  turnId: `turn_0${String(ordinal)}`,
});
const receipt = (
  method: string,
  target: { readonly id: string; readonly type: string },
  aggregateRevision: string,
) => ({
  actorId: "actor_local_user",
  aggregateRevision,
  commandId: "command_01",
  createdAt: at,
  eventCursor: "7",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: at,
});
const queuedTurn = {
  createdAt: at,
  id: "turn_01",
  input: { text: "Build it.", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_01",
  sessionRevision: "4",
  state: "queued",
  updatedAt: at,
} as const;

describe("Run ledger records", () => {
  it("derives Task state from the ordered dispatches", () => {
    const valid = [
      task,
      { ...task, state: "blocked" },
      {
        ...task,
        dispatches: [activeDispatch],
        revision: "2",
        state: "active",
      },
      {
        ...task,
        dispatches: [failedDispatch(1), { ...activeDispatch, ordinal: 2 }],
        failedDispatches: 1,
        state: "active",
      },
      {
        ...task,
        dispatches: [failedDispatch(1), failedDispatch(2), failedDispatch(3)],
        failedDispatches: 3,
        state: "stopped",
      },
      {
        ...task,
        dispatches: [
          failedDispatch(1),
          {
            ...activeDispatch,
            ordinal: 2,
            settledTurnId: "turn_09",
            state: "succeeded",
          },
        ],
        failedDispatches: 1,
        state: "succeeded",
      },
    ];
    valid.forEach((value) => {
      expect(runLedgerTaskSummarySchema.safeParse(value).success).toBe(true);
    });
  });

  it("rejects states, orders and counts the dispatches do not support", () => {
    [
      { ...task, state: "active" },
      { ...task, state: "succeeded" },
      { ...task, dispatches: [activeDispatch], state: "ready" },
      { ...task, dispatches: [failedDispatch(1)], state: "ready" },
      {
        ...task,
        dispatches: [failedDispatch(1), failedDispatch(2), failedDispatch(3)],
        failedDispatches: 3,
        state: "ready",
      },
      {
        ...task,
        dispatches: [{ ...activeDispatch, ordinal: 2 }],
        state: "active",
      },
      {
        ...task,
        dispatches: [activeDispatch, { ...failedDispatch(2) }],
        failedDispatches: 1,
        state: "ready",
      },
      {
        ...task,
        dispatches: [{ ...activeDispatch, settledTurnId: "turn_02" }],
      },
      { ...task, dispatches: [{ ...activeDispatch, state: "failed" }] },
      { ...task, revision: "0" },
      { ...task, extra: true },
    ].forEach((value) => {
      expect(runLedgerTaskSummarySchema.safeParse(value).success).toBe(false);
    });
  });

  it("requires settled evidence on full Tasks and none on active dispatches", () => {
    const full = { ...task, objective: "Build it." };
    expect(
      runLedgerTaskSchema.safeParse({
        ...full,
        dispatches: [{ ...failedDispatch(1), evidence: "Tests failed." }],
        failedDispatches: 1,
      }).success,
    ).toBe(true);
    [
      { ...full, dispatches: [failedDispatch(1)], failedDispatches: 1 },
      {
        ...full,
        dispatches: [{ ...activeDispatch, evidence: "early" }],
        state: "active",
      },
      {
        ...full,
        dispatches: [{ ...failedDispatch(1), evidence: "x".repeat(8193) }],
        failedDispatches: 1,
      },
    ].forEach((value) => {
      expect(runLedgerTaskSchema.safeParse(value).success).toBe(false);
    });
  });

  it("derives the Run state from its Task counts", () => {
    const counts = { active: 0, blocked: 0, ready: 0, stopped: 0 };
    expect(runLedgerRunSchema.safeParse(run).success).toBe(true);
    expect(
      runLedgerRunSchema.safeParse({
        ...run,
        state: "succeeded",
        taskCounts: { ...counts, succeeded: 2 },
      }).success,
    ).toBe(true);
    expect(
      runLedgerRunSchema.safeParse({
        ...run,
        state: "blocked",
        taskCounts: { ...counts, blocked: 1, stopped: 1, succeeded: 1 },
      }).success,
    ).toBe(true);
    [
      { ...run, state: "succeeded" },
      { ...run, state: "blocked" },
      { ...run, taskCounts: { ...counts, succeeded: 0 } },
      { ...run, taskCounts: { ...counts, succeeded: 33 } },
    ].forEach((value) => {
      expect(runLedgerRunSchema.safeParse(value).success).toBe(false);
    });
  });
});

describe("Run ledger requests", () => {
  const tasks = [
    { clientKey: "a", dependsOn: [], objective: "First." },
    { clientKey: "b", dependsOn: ["a"], objective: "Second." },
  ];

  it("accepts an acyclic graph without a root or Dispatch Task", () => {
    expect(
      create.safeParse({ commandId: "c1", tasks, workspaceId: "w1" }).success,
    ).toBe(true);
    expect(
      create.safeParse({
        commandId: "c1",
        tasks: [...tasks, { clientKey: "c", dependsOn: [], objective: "Z." }],
        workspaceId: "w1",
      }).success,
    ).toBe(true);
  });

  it("rejects cycles, missing or duplicate keys, deep chains and excess fields", () => {
    const chain = Array.from({ length: 9 }, (_, index) => ({
      clientKey: `t${String(index)}`,
      dependsOn: index === 0 ? [] : [`t${String(index - 1)}`],
      objective: "Step.",
    }));
    [
      [{ clientKey: "a", dependsOn: ["a"], objective: "Self." }],
      [
        { clientKey: "a", dependsOn: ["b"], objective: "A." },
        { clientKey: "b", dependsOn: ["a"], objective: "B." },
      ],
      [{ clientKey: "a", dependsOn: ["missing"], objective: "A." }],
      [tasks[0], tasks[0]],
      chain,
      [],
    ].forEach((graph) => {
      expect(
        create.safeParse({ commandId: "c1", tasks: graph, workspaceId: "w1" })
          .success,
      ).toBe(false);
    });
    expect(
      create.safeParse({
        commandId: "c1",
        rootTaskKey: "a",
        tasks,
        workspaceId: "w1",
      }).success,
    ).toBe(false);
  });

  it("bounds lists, evidence, revisions and outcomes", () => {
    expect(list.safeParse({ limit: 100, workspaceId: "w1" }).success).toBe(
      true,
    );
    expect(list.safeParse({ limit: 101, workspaceId: "w1" }).success).toBe(
      false,
    );
    expect(taskList.safeParse({ ready: true, runId: "r1" }).success).toBe(true);
    expect(taskList.safeParse({ ready: false, runId: "r1" }).success).toBe(
      false,
    );
    expect(taskShow.safeParse({ runId: "r1", taskId: "t1" }).success).toBe(
      true,
    );
    const dispatchInput = {
      commandId: "c1",
      expectedSessionRevision: "3",
      expectedTaskRevision: "1",
      runId: "r1",
      sessionId: "s1",
      taskId: "t1",
    };
    expect(dispatch.safeParse(dispatchInput).success).toBe(true);
    expect(
      dispatch.safeParse({ ...dispatchInput, expectedTaskRevision: "0" })
        .success,
    ).toBe(false);
    const settleInput = {
      commandId: "c2",
      evidence: "All tests pass.",
      expectedTaskRevision: "2",
      outcome: "succeeded",
      runId: "r1",
      sessionId: "s1",
      taskId: "t1",
    };
    expect(settle.safeParse(settleInput).success).toBe(true);
    expect(settle.safeParse({ ...settleInput, turnId: "turn_2" }).success).toBe(
      true,
    );
    [
      { ...settleInput, outcome: "stopped" },
      { ...settleInput, evidence: "" },
      { ...settleInput, evidence: "a\0b" },
      { ...settleInput, evidence: "é".repeat(4097) },
    ].forEach((value) => {
      expect(settle.safeParse(value).success).toBe(false);
    });
  });
});

describe("Run ledger results", () => {
  it("binds creation, dispatch and settlement to their receipts", () => {
    const created = {
      commandId: "command_01",
      delivery: "new",
      method: "run.ledger.create",
      receipt: receipt(
        "run.ledger.create",
        { id: "run_01", type: "run_ledger" },
        "1",
      ),
      run,
      tasks: [
        task,
        { ...task, clientKey: "b", id: "task_02", state: "blocked" },
      ],
    };
    expect(createResult.safeParse(created).success).toBe(true);
    expect(
      createResult.safeParse({
        ...created,
        receipt: receipt(
          "run.ledger.create",
          { id: "run_02", type: "run_ledger" },
          "1",
        ),
      }).success,
    ).toBe(false);
    expect(
      createResult.safeParse({ ...created, tasks: [task, task] }).success,
    ).toBe(false);

    const activeTask = {
      ...task,
      dispatches: [activeDispatch],
      revision: "2",
      state: "active",
    };
    const dispatched = {
      commandId: "command_01",
      delivery: "new",
      dispatch: activeDispatch,
      method: "run.ledger.task.dispatch",
      receipt: receipt(
        "run.ledger.task.dispatch",
        { id: "task_01", type: "run_ledger_task" },
        "2",
      ),
      task: activeTask,
      turn: queuedTurn,
    };
    expect(dispatchResult.safeParse(dispatched).success).toBe(true);
    [
      { ...dispatched, turn: { ...queuedTurn, id: "turn_02" } },
      { ...dispatched, turn: { ...queuedTurn, sessionId: "session_02" } },
      {
        ...dispatched,
        receipt: receipt(
          "run.ledger.task.dispatch",
          { id: "task_01", type: "run_ledger_task" },
          "1",
        ),
      },
    ].forEach((value) => {
      expect(dispatchResult.safeParse(value).success).toBe(false);
    });

    const settledTask = {
      ...task,
      dispatches: [
        {
          ...activeDispatch,
          evidence: "Done.",
          settledTurnId: "turn_01",
          state: "succeeded",
        },
      ],
      objective: "Build it.",
      revision: "3",
      state: "succeeded",
    };
    const settled = {
      commandId: "command_01",
      delivery: "duplicate",
      method: "run.ledger.task.settle",
      receipt: receipt(
        "run.ledger.task.settle",
        { id: "task_01", type: "run_ledger_task" },
        "3",
      ),
      task: settledTask,
    };
    expect(settleResult.safeParse(settled).success).toBe(true);
    expect(
      settleResult.safeParse({
        ...settled,
        task: {
          ...settledTask,
          dispatches: [activeDispatch],
          state: "active",
        },
      }).success,
    ).toBe(false);
  });

  it("keeps lists inside one Workspace and one Run", () => {
    expect(
      listResult.safeParse({ items: [run], method: "run.ledger.list" }).success,
    ).toBe(true);
    expect(
      listResult.safeParse({
        items: [run, { ...run, id: "run_02", workspaceId: "workspace_02" }],
        method: "run.ledger.list",
      }).success,
    ).toBe(false);
    expect(
      listResult.safeParse({
        items: [],
        method: "run.ledger.list",
        nextCursor: "c",
      }).success,
    ).toBe(false);
    expect(
      taskListResult.safeParse({
        items: [task],
        method: "run.ledger.task.list",
        run,
      }).success,
    ).toBe(true);
    expect(
      taskListResult.safeParse({
        items: [{ ...task, runId: "run_02" }],
        method: "run.ledger.task.list",
        run,
      }).success,
    ).toBe(false);
  });
});

describe("Run ledger registry", () => {
  const methods = [
    "run.ledger.create",
    "run.ledger.list",
    "run.ledger.task.dispatch",
    "run.ledger.task.list",
    "run.ledger.task.settle",
    "run.ledger.task.show",
  ] as const;

  it("registers every operation with receipts for mutations and coordinator tools", () => {
    expect(methods.map((method) => LOCAL_NODE_METHOD_EXPOSURE[method])).toEqual(
      methods.map(() => "unsupported"),
    );
    expect(
      methods.filter((method) =>
        (RECEIPT_LIST_FILTER_METHODS as readonly string[]).includes(method),
      ),
    ).toEqual([
      "run.ledger.create",
      "run.ledger.task.dispatch",
      "run.ledger.task.settle",
    ]);
    expect(
      methods.filter((method) =>
        (RECEIPT_LIST_NON_FILTER_METHODS as readonly string[]).includes(method),
      ),
    ).toEqual([
      "run.ledger.list",
      "run.ledger.task.list",
      "run.ledger.task.show",
    ]);
    expect(
      methods.every((method) =>
        (COORDINATOR_TOOL_OPERATIONS as readonly string[]).includes(method),
      ),
    ).toBe(true);
    expect(RUN_LEDGER_ERROR_CODES).toEqual([
      "run_task_not_active",
      "run_task_not_ready",
      "run_turn_unsettled",
    ]);
  });

  it("decodes requests and results through the local Node unions", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "run.ledger.task.list",
        parameters: { ready: true, runId: "run_01" },
      }).success,
    ).toBe(true);
    expect(
      localNodeSuccessResultSchema.safeParse({
        items: [task],
        method: "run.ledger.task.list",
        run,
      }).success,
    ).toBe(true);
  });
});
