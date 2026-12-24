import {
  runLedgerRunSchema,
  runLedgerTaskSummarySchema,
} from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  deriveTaskStates,
  type LedgerRecords,
  projectRun,
  projectTaskSummaries,
} from "./records.js";

const at = "2026-10-02T12:00:00.000Z";
/** SQLite answers NULL for an unsettled dispatch's columns. */
const absent: null = JSON.parse("null");
type Dispatch = NonNullable<
  ReturnType<LedgerRecords["dispatches"]["get"]>
>[number];

const task = (taskId: string) => ({
  clientKey: taskId,
  createdAt: at,
  objective: `Do ${taskId}.`,
  revision: 1,
  runId: "run_01",
  taskId,
  updatedAt: at,
});
const dispatch = (
  taskId: string,
  ordinal: number,
  state: Dispatch["state"],
): Dispatch => ({
  createdAt: at,
  dispatchId: `dispatch_${taskId}_${String(ordinal)}`,
  evidence: state === "active" ? absent : "Evidence.",
  ordinal,
  sessionId: `session_${taskId}`,
  settledTurnId:
    state === "active" ? absent : `turn_${taskId}_${String(ordinal)}`,
  state,
  taskId,
  turnId: `turn_${taskId}_${String(ordinal)}`,
  updatedAt: at,
});

/**
 *      a
 *     / \
 *    b   c
 *     \ /
 *      d    e (independent)
 */
const diamond = (dispatches: readonly Dispatch[] = []): LedgerRecords => ({
  dependencies: new Map([
    ["b", ["a"]],
    ["c", ["a"]],
    ["d", ["b", "c"]],
  ]),
  dispatches: dispatches.reduce((groups, row) => {
    groups.set(row.taskId, [...(groups.get(row.taskId) ?? []), row]);
    return groups;
  }, new Map<string, Dispatch[]>()),
  run: {
    createdAt: at,
    runId: "run_01",
    sequence: 1,
    workspaceId: "workspace_01",
  },
  tasks: ["a", "b", "c", "d", "e"].map(task),
});

const states = (records: LedgerRecords) =>
  Object.fromEntries(deriveTaskStates(records));

describe("Run ledger state derivation", () => {
  it("makes exactly the Tasks whose dependencies all succeeded ready", () => {
    expect(states(diamond())).toEqual({
      a: "ready",
      b: "blocked",
      c: "blocked",
      d: "blocked",
      e: "ready",
    });
    expect(states(diamond([dispatch("a", 1, "succeeded")]))).toEqual({
      a: "succeeded",
      b: "ready",
      c: "ready",
      d: "blocked",
      e: "ready",
    });
    expect(
      states(
        diamond([
          dispatch("a", 1, "succeeded"),
          dispatch("b", 1, "succeeded"),
          dispatch("c", 1, "active"),
        ]),
      ),
    ).toEqual({
      a: "succeeded",
      b: "succeeded",
      c: "active",
      d: "blocked",
      e: "ready",
    });
  });

  it("keeps a failed Task ready until its third failure stops it and blocks its dependents", () => {
    const twice = diamond([
      dispatch("a", 1, "failed"),
      dispatch("a", 2, "failed"),
    ]);
    expect(states(twice).a).toBe("ready");
    const thrice = diamond([
      dispatch("a", 1, "failed"),
      dispatch("a", 2, "failed"),
      dispatch("a", 3, "failed"),
      dispatch("e", 1, "succeeded"),
    ]);
    expect(states(thrice)).toEqual({
      a: "stopped",
      b: "blocked",
      c: "blocked",
      d: "blocked",
      e: "succeeded",
    });
    expect(projectRun(thrice)).toMatchObject({
      state: "blocked",
      taskCounts: { active: 0, blocked: 3, ready: 0, stopped: 1, succeeded: 1 },
    });
  });

  it("succeeds after a failed attempt and projects records the protocol accepts", () => {
    const records = diamond([
      dispatch("a", 1, "failed"),
      dispatch("a", 2, "succeeded"),
      dispatch("b", 1, "succeeded"),
      dispatch("c", 1, "succeeded"),
      dispatch("d", 1, "succeeded"),
      dispatch("e", 1, "succeeded"),
    ]);
    const run = projectRun(records);
    expect(run.state).toBe("succeeded");
    expect(runLedgerRunSchema.safeParse(run).success).toBe(true);
    const summaries = projectTaskSummaries(records);
    expect(summaries.find((summary) => summary.id === "a")).toMatchObject({
      failedDispatches: 1,
      state: "succeeded",
    });
    expect(
      summaries.every(
        (summary) => runLedgerTaskSummarySchema.safeParse(summary).success,
      ),
    ).toBe(true);
  });
});
