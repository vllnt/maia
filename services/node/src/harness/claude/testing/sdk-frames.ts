import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

import { sdkNull } from "../messages/index.js";

/** SDK messages use snake_case fields, so these frames come from entries. */
const frame = (entries: readonly (readonly [string, unknown])[]): SDKMessage =>
  Object.fromEntries(entries) as unknown as SDKMessage;

/** Claude's echo of a user message it took into a loop, as the replay flag makes it write. */
export const promptEcho = (text: string): SDKMessage =>
  frame([
    ["isReplay", true],
    ["message", { content: [{ text, type: "text" }], role: "user" }],
    ["parent_tool_use_id", sdkNull],
    ["session_id", "session_fixture"],
    ["type", "user"],
    ["uuid", "00000000-0000-4000-8000-000000000000"],
  ]);

/** A tool's output handed back to the model: a user frame that is no echo. */
export const toolResultFrame: SDKMessage = frame([
  [
    "message",
    {
      content: [
        Object.fromEntries([
          ["content", "done"],
          ["tool_use_id", "toolu_1"],
          ["type", "tool_result"],
        ]),
      ],
      role: "user",
    },
  ],
  ["parent_tool_use_id", sdkNull],
  ["session_id", "session_fixture"],
  ["type", "user"],
  ["uuid", "00000000-0000-4000-8000-000000000001"],
]);

/** Claude's answer for one tool call that failed with `text`. */
export const failedToolResultFrame = (
  toolUseId: string,
  text: string,
): SDKMessage =>
  frame([
    [
      "message",
      {
        content: [
          Object.fromEntries([
            ["content", text],
            ["is_error", true],
            ["tool_use_id", toolUseId],
            ["type", "tool_result"],
          ]),
        ],
        role: "user",
      },
    ],
    ["parent_tool_use_id", sdkNull],
    ["session_id", "session_fixture"],
    ["type", "user"],
    ["uuid", "00000000-0000-4000-8000-000000000002"],
  ]);

/** A compact boundary whose `compact_metadata` holds `metadata`'s entries. */
export const compactBoundary = (
  metadata: readonly (readonly [string, unknown])[],
): SDKMessage =>
  frame([
    ["compact_metadata", Object.fromEntries(metadata)],
    ["session_id", "session_fixture"],
    ["subtype", "compact_boundary"],
    ["type", "system"],
    ["uuid", "00000000-0000-4000-8000-000000000003"],
  ]);

/** A successful result whose loop read `inputTokens`. */
export const successResult = (text: string, inputTokens: number): SDKMessage =>
  frame([
    ["is_error", false],
    ["num_turns", 2],
    ["result", text],
    ["subtype", "success"],
    ["total_cost_usd", 0.01],
    ["type", "result"],
    [
      "usage",
      Object.fromEntries([
        ["input_tokens", inputTokens],
        ["output_tokens", 3],
      ]),
    ],
  ]);

/** The error result Claude writes when an interrupt cuts a loop short. */
export const interruptedResult: SDKMessage = frame([
  ["is_error", true],
  ["result", ""],
  ["subtype", "error_during_execution"],
  ["type", "result"],
]);

/** Claude's report that a background task ended, which it writes before it answers it. */
export const taskNotification = (
  taskId: string,
  options: { readonly ambient?: boolean } = {},
): SDKMessage =>
  frame([
    ...(options.ambient === undefined
      ? []
      : ([["ambient", options.ambient]] as const)),
    ["output_file", `/tmp/tasks/${taskId}.output`],
    ["session_id", "session_fixture"],
    ["status", "completed"],
    ["subtype", "task_notification"],
    ["summary", "Background command completed (exit code 0)"],
    ["task_id", taskId],
    ["type", "system"],
    ["uuid", "00000000-0000-4000-8000-000000000002"],
  ]);

/** The frame that opens each loop Claude runs, named by its message ID. */
export const loopInit = (uuid: string): SDKMessage =>
  frame([
    ["session_id", "session_fixture"],
    ["subtype", "init"],
    ["type", "system"],
    ["uuid", uuid],
  ]);

/** Claude's report that a task started, in the background or in the foreground. */
export const taskStarted = (
  taskId: string,
  options: {
    readonly backgrounded?: boolean;
    readonly description?: string;
    readonly taskType?: string;
  } = {},
): SDKMessage =>
  frame([
    ["description", options.description ?? "sleep 30; echo done"],
    ["is_backgrounded", options.backgrounded ?? true],
    ["session_id", "session_fixture"],
    ["subtype", "task_started"],
    ["task_id", taskId],
    ["task_type", options.taskType ?? "local_bash"],
    ["type", "system"],
    ["uuid", "00000000-0000-4000-8000-000000000003"],
  ]);

/** Claude's whole set of live background tasks after a change. */
export const backgroundTasksChanged = (
  tasks: readonly {
    readonly ambient?: boolean;
    readonly description: string;
    readonly taskId: string;
    readonly taskType: string;
  }[],
): SDKMessage =>
  frame([
    ["session_id", "session_fixture"],
    ["subtype", "background_tasks_changed"],
    [
      "tasks",
      tasks.map((task) =>
        Object.fromEntries<unknown>([
          ...(task.ambient === undefined
            ? []
            : [["ambient", task.ambient] as const]),
          ["description", task.description],
          ["task_id", task.taskId],
          ["task_type", task.taskType],
        ]),
      ),
    ],
    ["type", "system"],
    ["uuid", "00000000-0000-4000-8000-000000000004"],
  ]);
