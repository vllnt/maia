import { describe, expect, it } from "vitest";

import { orchestrationAggregateSchema } from "./aggregate-contract.js";
import { ORCHESTRATION_SCHEMA_VERSION } from "./version.js";

const recordedAt = "2026-08-11T20:00:00.000Z";

type TaskProjection = {
  readonly dependencies: readonly string[];
  readonly id: string;
  readonly objective?: string;
};

const task = (
  id: string,
  dependencies: readonly string[],
  objective?: string,
): TaskProjection => ({ dependencies, id, objective });

const aggregate = (
  tasks: readonly TaskProjection[],
  rootTaskId: string,
  dispatchTaskId = "task_dispatch",
) => ({
  attempt: {
    createdAt: recordedAt,
    id: "attempt_01",
    ordinal: 1,
    revision: "1",
    runId: "run_01",
    schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
    state: "active",
    taskId: dispatchTaskId,
    updatedAt: recordedAt,
  },
  dispatch: {
    attemptId: "attempt_01",
    createdAt: recordedAt,
    id: "dispatch_01",
    revision: "1",
    runId: "run_01",
    schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
    state: "active",
    taskId: dispatchTaskId,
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
  run: {
    coordinator: { actorId: "actor_local_user", epoch: 1 },
    createdAt: recordedAt,
    dispatchTaskId,
    id: "run_01",
    revision: "1",
    rootTaskId,
    schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
    state: "active",
    terminalId: "terminal_01",
    updatedAt: recordedAt,
    workspaceId: "workspace_01",
  },
  tasks: tasks.map((candidate) => ({
    clientKey: candidate.id,
    createdAt: recordedAt,
    dependencyTaskIds: candidate.dependencies,
    id: candidate.id,
    objective: candidate.objective ?? `Complete ${candidate.id}`,
    revision: "1",
    runId: "run_01",
    schemaVersion: ORCHESTRATION_SCHEMA_VERSION,
    state: candidate.id === dispatchTaskId ? "active" : "pending",
    updatedAt: recordedAt,
    workspaceId: "workspace_01",
  })),
});

const edgeLayer = (prefix: string, dependencies: readonly string[]) =>
  Array.from({ length: 8 }, (_, index) =>
    task(`task_${prefix}_${String(index)}`, dependencies),
  );

const edgeOverflowTasks = (() => {
  const first = edgeLayer("first", ["task_dispatch"]);
  const second = edgeLayer(
    "second",
    first.map((candidate) => candidate.id),
  );
  const third = edgeLayer(
    "third",
    second.map((candidate) => candidate.id),
  );
  return [
    task("task_dispatch", []),
    ...first,
    ...second,
    ...third,
    task(
      "task_root",
      third.map((candidate) => candidate.id),
    ),
  ];
})();

const fanoutLeaves = Array.from({ length: 9 }, (_, index) =>
  task(`task_leaf_${String(index)}`, ["task_dispatch"]),
);
const fanoutTasks = [
  task("task_dispatch", []),
  ...fanoutLeaves,
  task(
    "task_branch_a",
    fanoutLeaves.slice(0, 5).map((candidate) => candidate.id),
  ),
  task(
    "task_branch_b",
    fanoutLeaves.slice(5).map((candidate) => candidate.id),
  ),
  task("task_root", ["task_branch_a", "task_branch_b"]),
];

const deepTasks = Array.from({ length: 9 }, (_, index) =>
  task(
    index === 0 ? "task_dispatch" : `task_depth_${String(index)}`,
    index === 0
      ? []
      : [index === 1 ? "task_dispatch" : `task_depth_${String(index - 1)}`],
  ),
);

const largeObjectiveTasks = [
  task(
    "task_root",
    [
      "task_dispatch",
      ...Array.from(
        { length: 7 },
        (_, index) => `task_objective_${String(index)}`,
      ),
    ],
    "x".repeat(4096),
  ),
  task("task_dispatch", [], "x".repeat(4096)),
  ...Array.from({ length: 7 }, (_, index) =>
    task(`task_objective_${String(index)}`, [], "x".repeat(4096)),
  ),
];

describe("orchestration aggregate Task graph admission", () => {
  it.each([
    {
      name: "duplicate dependency IDs",
      value: aggregate(
        [
          task("task_root", ["task_dispatch", "task_dispatch"]),
          task("task_dispatch", []),
        ],
        "task_root",
      ),
    },
    {
      name: "self dependencies",
      value: aggregate(
        [
          task("task_root", ["task_self", "task_dispatch"]),
          task("task_self", ["task_self"]),
          task("task_dispatch", []),
        ],
        "task_root",
      ),
    },
    {
      name: "missing dependencies",
      value: aggregate(
        [task("task_root", ["task_missing"]), task("task_dispatch", [])],
        "task_root",
      ),
    },
    {
      name: "cycles",
      value: aggregate(
        [
          task("task_root", ["task_cycle", "task_dispatch"]),
          task("task_cycle", ["task_root"]),
          task("task_dispatch", []),
        ],
        "task_root",
      ),
    },
    {
      name: "unreachable Tasks",
      value: aggregate(
        [
          task("task_root", ["task_dispatch"]),
          task("task_dispatch", []),
          task("task_unreachable", []),
        ],
        "task_root",
      ),
    },
    {
      name: "Dispatch dependencies",
      value: aggregate(
        [
          task("task_root", ["task_dispatch"]),
          task("task_dispatch", ["task_leaf"]),
          task("task_leaf", []),
        ],
        "task_root",
      ),
    },
    {
      name: "more than 128 edges",
      value: aggregate(edgeOverflowTasks, "task_root"),
    },
    {
      name: "more than 8 direct dependents",
      value: aggregate(fanoutTasks, "task_root"),
    },
    {
      name: "more than 8 levels",
      value: aggregate(deepTasks, "task_depth_8"),
    },
    {
      name: "more than 32 KiB of objective content",
      value: aggregate(largeObjectiveTasks, "task_root"),
    },
  ])("rejects $name", ({ value }) => {
    expect(orchestrationAggregateSchema.safeParse(value).success).toBe(false);
  });
});
