import { describe, expect, it } from "vitest";

import { inspectOrchestrationRunCreateAdmission } from "./canonical.js";
import type { OrchestrationTaskInput } from "./contract.js";

const task = (
  clientKey: string,
  dependsOn: readonly string[],
): OrchestrationTaskInput => ({
  clientKey,
  dependsOn,
  objective: `complete ${clientKey}`,
});

const parameters = (tasks: readonly OrchestrationTaskInput[]) => ({
  commandId: "command_depth_test",
  expectedRevision: "0" as const,
  graph: {
    dispatchTaskKey: "leaf",
    rootTaskKey: "root",
    tasks,
  },
  terminalId: "terminal_depth_test",
  workspaceId: "workspace_depth_test",
});

describe("orchestration Run admission", () => {
  it("rejects the longest path through a converging DAG even when the shared branch was first visited shallowly", () => {
    const tasks = [
      task("root", ["short", "long1"]),
      task("short", ["shared"]),
      task("long1", ["long2"]),
      task("long2", ["long3"]),
      task("long3", ["long4"]),
      task("long4", ["long5"]),
      task("long5", ["long6"]),
      task("long6", ["shared"]),
      task("shared", ["leaf"]),
      task("leaf", []),
    ];

    expect(() =>
      inspectOrchestrationRunCreateAdmission(parameters(tasks)),
    ).toThrow(/maximum depth/u);
  });

  it("keeps cycle and disconnected rejection distinct", () => {
    expect(() =>
      inspectOrchestrationRunCreateAdmission(
        parameters([
          task("root", ["cycle"]),
          task("cycle", ["root"]),
          task("leaf", []),
        ]),
      ),
    ).toThrow(/cycle/u);

    expect(() =>
      inspectOrchestrationRunCreateAdmission(
        parameters([
          task("root", ["leaf"]),
          task("leaf", []),
          task("other", []),
        ]),
      ),
    ).toThrow(/reachable/u);
  });
});
