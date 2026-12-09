import { describe, expect, it } from "vitest";

import {
  backgroundTasksChanged,
  promptEcho,
  taskNotification,
  taskStarted,
} from "../testing/sdk-frames.js";

import { claudeBackgroundEnd, claudeBackgroundStarts } from "./frames.js";

describe("Claude background frames", () => {
  it("starts a job for a task registered in the background, by its kind", () => {
    expect(claudeBackgroundStarts(taskStarted("task_1"))).toEqual([
      { kind: "shell", label: "sleep 30; echo done", nativeId: "task_1" },
    ]);
    expect(
      claudeBackgroundStarts(
        taskStarted("task_2", {
          description: "watch CI",
          taskType: "monitor_mcp",
        }),
      ),
    ).toEqual([{ kind: "monitor", label: "watch CI", nativeId: "task_2" }]);
    expect(
      claudeBackgroundStarts(
        taskStarted("task_3", {
          description: "review",
          taskType: "local_agent",
        }),
      ),
    ).toEqual([{ kind: "task", label: "review", nativeId: "task_3" }]);
  });

  it("starts no job for a foreground task, another frame or an ambient task", () => {
    expect(
      claudeBackgroundStarts(taskStarted("task_1", { backgrounded: false })),
    ).toEqual([]);
    expect(claudeBackgroundStarts(promptEcho("hello"))).toEqual([]);
    expect(
      claudeBackgroundStarts(
        backgroundTasksChanged([
          {
            ambient: true,
            description: "index",
            taskId: "task_ambient",
            taskType: "local_agent",
          },
          {
            description: "sleep 60",
            taskId: "task_moved",
            taskType: "local_bash",
          },
        ]),
      ),
    ).toEqual([{ kind: "shell", label: "sleep 60", nativeId: "task_moved" }]);
  });

  it("ends the job a task notification names, never for an ambient task", () => {
    expect(claudeBackgroundEnd(taskNotification("task_1"))).toEqual({
      end: "completed",
      nativeId: "task_1",
    });
    expect(
      claudeBackgroundEnd(taskNotification("task_1", { ambient: true })),
    ).toBeUndefined();
    expect(claudeBackgroundEnd(promptEcho("hello"))).toBeUndefined();
  });
});
