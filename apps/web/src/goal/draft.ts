import {
  goalSetParametersSchema,
  type SessionCreateParameters,
  type SessionGoal,
} from "@maiaos/sdk";

/** One definition-of-done line as a person types it, with the command that checks it, or an empty `check`. */
export type DodRow = { readonly check: string; readonly text: string };

/** A goal as a person types it: the text, then its definition-of-done lines. */
export type GoalDraft = {
  readonly dod: readonly DodRow[];
  readonly text: string;
};

/** A goal as `session.create` and `goal.set` take it. */
export type GoalSpec = NonNullable<SessionCreateParameters["goal"]>;

/** A draft as the Node takes it, or the words for why it does not. An empty draft is no goal. */
export type GoalReading =
  | { readonly goal?: GoalSpec; readonly status: "ready" }
  | { readonly problem: string; readonly status: "invalid" };

export const EMPTY_GOAL: GoalDraft = { dod: [], text: "" };

/** What the form says about lines without the goal they belong to. */
export const GOAL_REQUIRED =
  "Write the goal its definition-of-done lines belong to.";

/** What the form says about a check without its line. */
export const LINE_REQUIRED = "Write the line each check proves.";

/** Stands in for the IDs the Node gives at send time, so `goal.set`'s own schema checks the goal. */
const PLACEHOLDER = { commandId: "command_draft", sessionId: "session_draft" };

const specOf = (text: string, rows: readonly DodRow[]): GoalSpec => ({
  ...(rows.length === 0
    ? {}
    : {
        dod: rows.map(({ check, text: line }) => ({
          ...(check === "" ? {} : { run: check }),
          text: line,
        })),
      }),
  text,
});

/** The first line of the schema's own words, as a sentence about the goal. */
const schemaProblem = (spec: GoalSpec): string | undefined => {
  const checked = goalSetParametersSchema.safeParse({
    ...PLACEHOLDER,
    ...spec,
  });
  if (checked.success) return undefined;
  const { error } = checked;
  const [first = ""] = (
    error instanceof Error ? error.message : String(error)
  ).split("\n");
  return `The Node does not take this goal: ${first}`;
};

/**
 * The one reading of a goal draft. It trims the texts and leaves out a line
 * with neither text nor check. No text and no line is no goal; lines need the
 * goal's text, and a check needs its line. `goal.set`'s own schema checks the
 * rest, such as the bounds of each text and the number of lines.
 */
export const readGoalDraft = (draft: GoalDraft): GoalReading => {
  const text = draft.text.trim();
  const rows = draft.dod
    .map(({ check, text: line }) => ({
      check: check.trim(),
      text: line.trim(),
    }))
    .filter(({ check, text: line }) => check !== "" || line !== "");
  if (text === "" && rows.length === 0) return { status: "ready" };
  if (text === "") return { problem: GOAL_REQUIRED, status: "invalid" };
  if (rows.some(({ text: line }) => line === ""))
    return { problem: LINE_REQUIRED, status: "invalid" };
  const spec = specOf(text, rows);
  const problem = schemaProblem(spec);
  return problem === undefined
    ? { goal: spec, status: "ready" }
    : { problem, status: "invalid" };
};

/** The draft a person edits a goal from: its text and lines as the Node holds them. */
export const draftOf = ({ dod, text }: SessionGoal): GoalDraft => ({
  dod: dod.map(({ run, text: line }) => ({ check: run ?? "", text: line })),
  text,
});

const sameLines = (
  left: GoalSpec["dod"] = [],
  right: GoalSpec["dod"] = [],
): boolean =>
  left.length === right.length &&
  left.every(
    (line, index) =>
      line.text === right[index]?.text && line.run === right[index].run,
  );

/** What a `goal.update` sends: the text and the lines that differ from the goal's. */
export type GoalUpdate = Partial<GoalSpec>;

/** An edit of a goal: nothing to send, the words for why the Node would refuse it, or the update. */
export type GoalUpdateReading =
  | { readonly problem: string; readonly status: "invalid" }
  | { readonly status: "ready"; readonly update: GoalUpdate }
  | { readonly status: "unchanged" };

/** What the form says when an edit removes every line. */
export const LINES_KEPT =
  "A goal with a definition of done keeps at least one line. Clear the goal to start again.";

/**
 * The update an edit of `goal` makes: the changed text, the changed lines,
 * or both. The Node keeps at least one line once a goal has lines, so an
 * edit that removes every line is a problem.
 */
export const readGoalUpdate = (
  goal: SessionGoal,
  spec: GoalSpec,
): GoalUpdateReading => {
  if (spec.dod === undefined && goal.dod.length > 0)
    return { problem: LINES_KEPT, status: "invalid" };
  const current = draftOf(goal);
  const update = {
    ...(sameLines(specOf(current.text, current.dod).dod, spec.dod)
      ? {}
      : { dod: spec.dod }),
    ...(spec.text === goal.text ? {} : { text: spec.text }),
  };
  return Object.keys(update).length === 0
    ? { status: "unchanged" }
    : { status: "ready", update };
};
