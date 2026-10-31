// Provenance: the `/tasks` board view and task prompt frame of
// an earlier private harness configuration extensions/pi-tasks (commands.ts, runtime.ts) at commit
// b90808fbd2e51301ab8351367c69c5166c44ead7, reviewed and reduced for the
// standalone `maia agent` (D-069). Managed Sessions leave both to the Node.
import type {
  BeforeAgentStartEvent,
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Data, Effect } from "effect";

import {
  buildTasksSection,
  formatTasks,
  type TaskRow,
  TASKS_SECTION,
} from "./summary.js";

/** A task ledger that is unreadable, unsafe or incompatible. */
export class TaskLedgerError extends Data.TaggedError("TaskLedgerError")<{
  readonly message: string;
}> {}

/** Reads one Session's task ledger, as the task tool does. */
export type TaskLedgerReader = (
  sessionId: string,
) => Effect.Effect<readonly TaskRow[], TaskLedgerError>;

const VIEWS = ["all", "open"] as const;

const showTasks = (
  read: TaskLedgerReader,
  argumentsText: string,
  context: ExtensionCommandContext,
): Effect.Effect<void> => {
  const view = argumentsText.trim().toLowerCase();
  if (view !== "" && view !== "all" && view !== "open") {
    return Effect.sync(() => {
      context.ui.notify("Usage: /tasks [open|all]", "warning");
    });
  }
  return read(context.sessionManager.getSessionId()).pipe(
    Effect.map((tasks) => formatTasks(tasks, view === "all")),
    Effect.catchTag("TaskLedgerError", (error) =>
      Effect.succeed(error.message),
    ),
    Effect.flatMap((text) =>
      Effect.sync(() => {
        context.ui.notify(text, "info");
      }),
    ),
  );
};

const projectTasks = (
  read: TaskLedgerReader,
  event: BeforeAgentStartEvent,
  context: ExtensionContext,
): Effect.Effect<void, TaskLedgerError> =>
  read(context.sessionManager.getSessionId()).pipe(
    Effect.map((tasks) => {
      const section = buildTasksSection(tasks);
      if (section === undefined) return;
      event.systemPromptOptions.sections[TASKS_SECTION] = section.text;
    }),
  );

/**
 * Registers the `/tasks` view, which people use and which changes nothing, and the bounded open-task
 * section added to the system prompt before each run.
 */
export const registerTasksContext = (
  pi: ExtensionAPI,
  read: TaskLedgerReader,
) => {
  pi.registerCommand("tasks", {
    description:
      "List this session's open tasks, or every task with /tasks all",
    getArgumentCompletions: (prefix) =>
      VIEWS.filter((view) => view.startsWith(prefix.trim().toLowerCase())).map(
        (value) => ({ label: value, value }),
      ),
    handler: (argumentsText, context) =>
      Effect.runPromise(showTasks(read, argumentsText, context)),
  });
  pi.on("before_agent_start", (event, context) =>
    Effect.runPromise(projectTasks(read, event, context)),
  );
};
