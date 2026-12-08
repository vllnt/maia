import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

import type {
  BackgroundJobEnd,
  BackgroundJobKind,
  BackgroundJobStart,
} from "../../conversation/index.js";

/** Claude names a shell task `local_bash`, and a watcher's task type says it watches; any other is a task. */
const kindOf = (taskType: string | undefined): BackgroundJobKind => {
  if (taskType === "local_bash" || taskType === "shell") return "shell";
  return taskType?.includes("monitor") === true ? "monitor" : "task";
};

/**
 * The background jobs a frame says started. A task registered in the
 * background starts one; the live set Claude reports on each change starts
 * any it names that the Node has not seen, such as a foreground task moved to
 * the background. Ambient housekeeping tasks are not the Session's work.
 */
export const claudeBackgroundStarts = (
  message: SDKMessage,
): readonly BackgroundJobStart[] => {
  if (message.type !== "system") return [];
  if (message.subtype === "task_started")
    return message.is_backgrounded === true && message.skip_transcript !== true
      ? [
          {
            kind: kindOf(message.task_type),
            label: message.description,
            nativeId: message.task_id,
          },
        ]
      : [];
  if (message.subtype === "background_tasks_changed")
    return message.tasks
      .filter(({ ambient }) => ambient !== true)
      .map((task) => ({
        kind: kindOf(task.task_type),
        label: task.description,
        nativeId: task.task_id,
      }));
  return [];
};

/** The job a non-ambient task notification ends, and how. */
export const claudeBackgroundEnd = (
  message: SDKMessage,
): undefined | { readonly end: BackgroundJobEnd; readonly nativeId: string } =>
  message.type === "system" &&
  message.subtype === "task_notification" &&
  message.ambient !== true
    ? { end: message.status, nativeId: message.task_id }
    : undefined;
