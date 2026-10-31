// Provenance: a reviewed port of the `/goal` grammar in an earlier private harness configuration
// extensions/pi-goal/actions.ts (parseCommandArgs, commandCompletions) at
// commit b90808fbd2e51301ab8351367c69c5166c44ead7, reduced to Maia's goal
// actions (D-069). A human rewrite stores the given words: Maia has no
// second model to rewrite them, and `raw` and `clear` stay rejected. The
// source's `start`, `block`, `complete` and `cancel` verbs and the reason
// and evidence arguments have no Maia goal field to fill. Its `set` alias is
// dropped so that `/goal set up CI` keeps every word.
import type { GoalSnapshot } from "./section.js";

const MAXIMUM_OBJECTIVE_LENGTH = 2048;
const ACTIONS = [
  "abandon",
  "done",
  "pause",
  "resume",
  "rewrite",
  "show",
  "status",
] as const;
const VERB =
  /^(abandon|clear|done|pause|raw|resume|rewrite|show|status)(?:\s+([\s\S]+))?$/iu;

/** A `/goal` request: a read or a mutation the goal tool also accepts. */
export type GoalCommand =
  | { readonly action: "abandon" | "done" | "pause" | "resume" }
  | { readonly action: "rewrite"; readonly objective: string }
  | { readonly action: "show" | "status" };

/** A rejected `/goal` line and the reason shown to the user. */
export type GoalCommandRejection = { readonly rejected: string };

const rewrite = (prose: string): GoalCommand | GoalCommandRejection =>
  prose.length > MAXIMUM_OBJECTIVE_LENGTH
    ? {
        rejected: `The goal objective is limited to ${String(MAXIMUM_OBJECTIVE_LENGTH)} characters.`,
      }
    : { action: "rewrite", objective: prose };

const TRANSITIONS = ["abandon", "done", "pause", "resume"] as const;
type Transition = (typeof TRANSITIONS)[number];

const TRANSITION_NAMES: ReadonlySet<string> = new Set(TRANSITIONS);

const isTransition = (action: string): action is Transition =>
  TRANSITION_NAMES.has(action);

const verb = (
  action: string,
  rest: string | undefined,
): GoalCommand | GoalCommandRejection => {
  if (action === "rewrite") {
    return rest === undefined
      ? { rejected: "Usage: /goal rewrite <objective>" }
      : rewrite(rest);
  }
  if (action === "show" || action === "status" || isTransition(action)) {
    return rest === undefined
      ? { action }
      : { rejected: `/goal ${action} takes no arguments.` };
  }
  return {
    rejected: `/goal ${action} is not supported: use /goal rewrite <objective>, /goal done or /goal abandon.`,
  };
};

/**
 * Parses `/goal` arguments. Nothing means `status`; text that starts with no
 * known verb becomes the new goal.
 */
export const parseGoalCommand = (
  argumentsText: string,
): GoalCommand | GoalCommandRejection => {
  const trimmed = argumentsText.trim();
  if (trimmed.length === 0) return { action: "status" };
  const match = VERB.exec(trimmed);
  if (match === null) return rewrite(trimmed);
  const rest = match[2]?.trim();
  return verb(
    (match[1] ?? "").toLowerCase(),
    rest === undefined || rest.length === 0 ? undefined : rest,
  );
};

/** Verb completions for `/goal`. */
export const goalCompletions = (prefix: string) => {
  const normalized = prefix.trim().toLowerCase();
  return ACTIONS.filter((action) => action.startsWith(normalized)).map(
    (value) => ({ label: value, value }),
  );
};

const isGoal = (value: unknown): value is GoalSnapshot =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "objective") === "string";

/** The one-line summary for `/goal status` and every change. */
export const formatGoalStatus = (value: unknown): string => {
  if (!isGoal(value)) return "No session goal. Set one with /goal <objective>.";
  return [
    `Goal [${value.status}] revision ${String(value.revision)}: ${value.objective}`,
    `Next: ${value.next}`,
    `Verification: ${value.verification}`,
  ].join("\n");
};

const bulletList = (items: readonly string[]): readonly string[] =>
  items.length === 0 ? ["  (none)"] : items.map((item) => `  - ${item}`);

/** Every goal field, for `/goal show`. */
export const formatGoalDetails = (value: unknown): string => {
  if (!isGoal(value)) return formatGoalStatus(value);
  return [
    formatGoalStatus(value),
    "Success:",
    ...bulletList(value.success),
    "Constraints:",
    ...bulletList(value.constraints),
  ].join("\n");
};
