// Provenance: the `/goal` command and goal prompt frame of an earlier private harness configuration
// extensions/pi-goal (commands.ts, lifecycle.ts) at commit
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
  formatGoalDetails,
  formatGoalStatus,
  type GoalCommand,
  goalCompletions,
  parseGoalCommand,
} from "./command.js";
import {
  buildGoalSection,
  GOAL_SECTION,
  type GoalSnapshot,
} from "./section.js";

/** A goal state that is missing, unreadable, unsafe or refuses the change. */
export class GoalStoreError extends Data.TaggedError("GoalStoreError")<{
  readonly message: string;
}> {}

/** The goal ledger of one Session, as the goal tool reads and changes it. */
export type GoalStore = {
  readonly read: (
    sessionId: string,
  ) => Effect.Effect<GoalSnapshot | undefined, GoalStoreError>;
  readonly run: (
    sessionId: string,
    command: GoalCommand,
  ) => Effect.Effect<unknown, GoalStoreError>;
};

type Level = "error" | "info" | "warning";

const notify = (context: ExtensionCommandContext, text: string, level: Level) =>
  Effect.sync(() => {
    context.ui.notify(text, level);
  });

const runCommand = (
  store: GoalStore,
  argumentsText: string,
  context: ExtensionCommandContext,
): Effect.Effect<void> => {
  const parsed = parseGoalCommand(argumentsText);
  if ("rejected" in parsed) return notify(context, parsed.rejected, "warning");
  const format =
    parsed.action === "show" ? formatGoalDetails : formatGoalStatus;
  return store.run(context.sessionManager.getSessionId(), parsed).pipe(
    Effect.flatMap((goal) => notify(context, format(goal), "info")),
    Effect.catchTag("GoalStoreError", (error) =>
      notify(context, error.message, "error"),
    ),
  );
};

const projectGoal = (
  store: GoalStore,
  event: BeforeAgentStartEvent,
  context: ExtensionContext,
): Effect.Effect<void, GoalStoreError> =>
  store.read(context.sessionManager.getSessionId()).pipe(
    Effect.map((goal) => {
      const section = buildGoalSection(goal);
      if (section === undefined) return;
      event.systemPromptOptions.sections[GOAL_SECTION] = section.text;
    }),
  );

/**
 * Registers the `/goal` command for people, never the model, and the bounded active-goal
 * section added to the system prompt before each run.
 */
export const registerGoalContext = (pi: ExtensionAPI, store: GoalStore) => {
  pi.registerCommand("goal", {
    description:
      "Show, rewrite, pause, resume or close this session's goal (/goal <objective> rewrites it)",
    getArgumentCompletions: goalCompletions,
    handler: (argumentsText, context) =>
      Effect.runPromise(runCommand(store, argumentsText, context)),
  });
  pi.on("before_agent_start", (event, context) =>
    Effect.runPromise(projectGoal(store, event, context)),
  );
};
