import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema as at,
} from "../envelope/effect-schema.js";
import { hasControlCharacter } from "../envelope/index.js";

/** The most UTF-8 bytes a goal's text may hold. */
export const MAX_GOAL_TEXT_BYTES = 131_072;

/** The most numbered lines a goal's definition of done holds. */
export const MAX_GOAL_DOD_LINES = 32;

/** The most UTF-8 bytes one definition-of-done line, or the evidence that marks it done, may hold. */
export const MAX_GOAL_LINE_BYTES = 1024;

/** The most earlier versions of a goal one `goal.show` returns. */
export const MAX_GOAL_HISTORY = 16;

/** The most goals one `goal.list` returns. */
export const MAX_GOAL_LIST = 50;

/** The most turns a goal's budget may allow. */
export const MAX_GOAL_BUDGET_TURNS = 10_000;

/**
 * Where a goal stands (X2b). `active`, `paused` and `blocked` are open;
 * `done`, `failed`, `cancelled` and `budget` end it. A person or the
 * Session's parent moves it with `goal.transition`; the Node alone moves it to
 * `budget`, once the Session spends its budget.
 */
export const GOAL_STATES = [
  "active",
  "paused",
  "blocked",
  "done",
  "failed",
  "cancelled",
  "budget",
] as const;

/** The states of a goal still open: it ends in none of them. */
export const OPEN_GOAL_STATES = [
  "active",
  "paused",
  "blocked",
] as const satisfies readonly (typeof GOAL_STATES)[number][];

/** The characters of a goal's text a Session list carries, ending in `…` when it cuts. */
export const SESSION_LIST_GOAL_PREVIEW_LENGTH = 200;

/** The states a person or a parent may move a goal to; `budget` is the Node's alone. */
export const GOAL_TRANSITION_STATES = [
  "active",
  "paused",
  "blocked",
  "done",
  "failed",
  "cancelled",
] as const satisfies readonly (typeof GOAL_STATES)[number][];

/** The units a goal's budget counts; the Node counts the turns it admits to the Session. */
export const GOAL_BUDGET_UNITS = ["turns"] as const;

/** A turn refused because the Session's goal spent its budget; the Node stopped the Session. */
export const GOAL_BUDGET_EXHAUSTED_ERROR_CODE =
  "goal_budget_exhausted" as const;

/**
 * New work an agent asks for on a Session a person paused (DRIFT, D-364): a
 * turn, a steer or a child under the paused goal. A person's turn still runs.
 */
export const SESSION_PAUSED_ERROR_CODE = "session_paused" as const;

/** The most open turns one pause interrupts, the Session's and its subtree's. */
export const MAX_PAUSE_TURNS = 64;

/** A goal change's receipt target: the Session's goal, named by its Session ID. */
export const SESSION_GOAL_TARGET_TYPE = "session-goal" as const;

const utf8 = new TextEncoder();

/** A record's revision: the first is 1, and a change advances it by one. */
const revision = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);

const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));

/**
 * A goal as a person writes it. A UTF-16 length never exceeds the UTF-8 byte
 * length, so the first bound is a cheap guard that runs before the byte count.
 */
const goalText = Schema.String.check(
  Schema.isBetweenLength(1, MAX_GOAL_TEXT_BYTES),
  Schema.makeFilter((value) => value.trim().length > 0, {
    expected: "goal text that is not only whitespace",
  }),
  Schema.makeFilter(
    (value) => utf8.encode(value).byteLength <= MAX_GOAL_TEXT_BYTES,
    {
      expected: `goal text of at most ${String(MAX_GOAL_TEXT_BYTES)} UTF-8 bytes`,
    },
  ),
);

/** One line of text of at most `MAX_GOAL_LINE_BYTES`, with no control character and some text that is not whitespace. */
const goalLine = (what: string) =>
  Schema.String.check(
    Schema.isBetweenLength(1, MAX_GOAL_LINE_BYTES),
    Schema.makeFilter(
      (value) => value.trim().length > 0 && !hasControlCharacter(value),
      { expected: `${what} on one line, not only whitespace` },
    ),
    Schema.makeFilter(
      (value) => utf8.encode(value).byteLength <= MAX_GOAL_LINE_BYTES,
      {
        expected: `${what} of at most ${String(MAX_GOAL_LINE_BYTES)} UTF-8 bytes`,
      },
    ),
  );

const lineNumber = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_GOAL_DOD_LINES, minimum: 1 }),
);

const goalState = Schema.Literals(GOAL_STATES);

/** Who marked a line done and with what: a person or the Session's parent, never the Session alone. */
const goalLineDone = Schema.Struct({
  at,
  by: id,
  evidence: goalLine("evidence"),
});

const dodText = goalLine("a definition-of-done line");

/** A command the Session runs to show a definition-of-done line holds; the Node never runs it. */
const dodCheck = goalLine("a definition-of-done check");

/**
 * A numbered definition-of-done line; `run` is the check that proves it, and
 * `done` is `null` until a person or the parent marks it.
 */
const goalDodLine = Schema.Struct({
  done: Schema.NullOr(goalLineDone),
  line: lineNumber,
  run: Schema.optional(dodCheck),
  text: dodText,
});

/** A definition-of-done line as written: its text and, optionally, the check that proves it. */
const goalDodEntry = Schema.Struct({
  run: Schema.optional(dodCheck),
  text: dodText,
});
const goalDodInputs = Schema.Array(goalDodEntry).check(
  Schema.isBetweenLength(1, MAX_GOAL_DOD_LINES),
);

/** A goal's version: the first set is 1, and each set or update of its text or definition of done adds one. */
const goalVersion = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

const budgetLimit = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_GOAL_BUDGET_TURNS, minimum: 1 }),
);

/** What a goal may spend, in a named unit. */
const goalBudgetLimit = Schema.Struct({
  limit: budgetLimit,
  unit: Schema.Literals(GOAL_BUDGET_UNITS),
});

/** The budget with what the Session spent of it so far. */
const goalBudget = Schema.Struct({
  limit: budgetLimit,
  unit: Schema.Literals(GOAL_BUDGET_UNITS),
  used: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

/**
 * The goal a Session works toward. `revision` counts the Session's goal
 * record: the first goal is 1, every change advances it by one, and a clear
 * never resets it. `digest` is the SHA-256 of the UTF-8 text. `dod` holds
 * the definition of done, numbered from 1; `budget` is `null` when the goal
 * set none.
 */
export const sessionGoalEffectSchema = Schema.Struct({
  budget: Schema.NullOr(goalBudget),
  digest,
  dod: Schema.Array(goalDodLine).check(
    Schema.isMaxLength(MAX_GOAL_DOD_LINES),
    Schema.makeFilter(
      (lines) => lines.every(({ line }, index) => line === index + 1),
      { expected: "definition-of-done lines numbered from 1 in order" },
    ),
  ),
  /** The `session.pause.confirm` command that paused the goal; a person alone lifts that pause. */
  pausedBy: Schema.optional(id),
  revision,
  sessionId: id,
  setAt: at,
  state: goalState,
  text: goalText,
  version: goalVersion,
}).check(
  Schema.makeFilter(
    (goal) => goal.pausedBy === undefined || goal.state === "paused",
    { expected: "a pause marker on a paused goal alone" },
  ),
);

/** A goal as `goal.set` and `session.create` give it: the text and its definition of done. */
export const goalSpecEffectSchema = Schema.Struct({
  dod: Schema.optional(goalDodInputs),
  text: goalText,
});

export const goalSetParametersEffectSchema = Schema.Struct({
  ...goalSpecEffectSchema.fields,
  budget: Schema.optional(goalBudgetLimit),
  commandId: id,
  sessionId: id,
});
/** `history` names how much of the goal's history to return: its newest versions, the current one first. */
export const goalShowParametersEffectSchema = Schema.Struct({
  history: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: MAX_GOAL_HISTORY, minimum: 1 }),
    ),
  ),
  sessionId: id,
});
/**
 * The goals of one Project's Sessions that the reader may read: a person
 * reads every one, an orchestrator Session its own and its children's, a
 * worker Session its own. `state` keeps the goals in that state.
 */
export const goalListParametersEffectSchema = Schema.Struct({
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ maximum: MAX_GOAL_LIST, minimum: 1 })),
  ),
  projectId: id,
  state: Schema.optional(goalState),
});
/**
 * A new version of the goal: its text, its definition of done or both. A new
 * definition of done keeps the mark of each line whose text and check stay
 * the same.
 */
export const goalUpdateParametersEffectSchema = Schema.Struct({
  commandId: id,
  dod: Schema.optional(goalDodInputs),
  expectedRevision: revision,
  sessionId: id,
  text: Schema.optional(goalText),
}).check(
  Schema.makeFilter(
    (value) => value.text !== undefined || value.dod !== undefined,
    { expected: "a new text, a new definition of done or both" },
  ),
);
export const goalClearParametersEffectSchema = Schema.Struct({
  commandId: id,
  expectedRevision: revision,
  sessionId: id,
});
/** Marks one definition-of-done line done with a reference to its evidence. */
export const goalMarkParametersEffectSchema = Schema.Struct({
  commandId: id,
  evidence: goalLine("evidence"),
  expectedRevision: revision,
  line: lineNumber,
  sessionId: id,
});
export const goalTransitionParametersEffectSchema = Schema.Struct({
  commandId: id,
  expectedRevision: revision,
  sessionId: id,
  state: Schema.Literals(GOAL_TRANSITION_STATES),
});

const mutation = {
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  receipt: commandReceiptEffectSchema,
};
const setting = Schema.Struct({
  ...mutation,
  goal: sessionGoalEffectSchema,
  method: Schema.Literal("goal.set"),
});
const updating = Schema.Struct({
  ...mutation,
  expectedRevision: revision,
  goal: sessionGoalEffectSchema,
  method: Schema.Literal("goal.update"),
});
const marking = Schema.Struct({
  ...mutation,
  expectedRevision: revision,
  goal: sessionGoalEffectSchema,
  method: Schema.Literal("goal.mark"),
});
const transitioning = Schema.Struct({
  ...mutation,
  expectedRevision: revision,
  goal: sessionGoalEffectSchema,
  method: Schema.Literal("goal.transition"),
});
const clearing = Schema.Struct({
  ...mutation,
  expectedRevision: revision,
  method: Schema.Literal("goal.clear"),
  revision,
  sessionId: id,
});

const receiptMatches = (value: {
  readonly commandId: string;
  readonly method: string;
  readonly receipt: typeof commandReceiptEffectSchema.Type;
  readonly target: {
    readonly id: string;
    readonly revision: string;
    readonly type: string;
  };
}): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === value.target.type &&
  value.receipt.target.id === value.target.id &&
  value.receipt.aggregateRevision === value.target.revision;
const advancedByOne = (value: {
  readonly expectedRevision: string;
  readonly target: { readonly revision: string };
}): boolean =>
  BigInt(value.target.revision) === BigInt(value.expectedRevision) + 1n;

const goalTarget = (value: {
  readonly goal: typeof sessionGoalEffectSchema.Type;
}) => ({
  id: value.goal.sessionId,
  revision: value.goal.revision,
  type: SESSION_GOAL_TARGET_TYPE,
});
const clearTarget = (value: {
  readonly revision: string;
  readonly sessionId: string;
}) => ({
  id: value.sessionId,
  revision: value.revision,
  type: SESSION_GOAL_TARGET_TYPE,
});

export const goalSetResultEffectSchema = setting.check(
  Schema.makeFilter((value) =>
    receiptMatches({ ...value, target: goalTarget(value) }),
  ),
);
/** A change that names the revision it replaces and leaves a goal one revision on. */
const goalChange = Schema.makeFilter(
  (value: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly goal: typeof sessionGoalEffectSchema.Type;
    readonly method: string;
    readonly receipt: typeof commandReceiptEffectSchema.Type;
  }) => {
    const target = goalTarget(value);
    return (
      receiptMatches({ ...value, target }) &&
      advancedByOne({ ...value, target })
    );
  },
);
/** One open turn (queued, dispatching or running) a pause interrupts, named by its Session. */
const pauseTurns = Schema.Array(
  Schema.Struct({ sessionId: id, turnId: id }),
).check(Schema.isMaxLength(MAX_PAUSE_TURNS));
/** Its command ID leaves room for the Node's derived `.pause.<n>` interrupt of each turn. */
const pauseChange = {
  commandId: id.check(Schema.isMaxLength(118)),
  expectedRevision: revision,
  sessionId: id,
};
/** What a pause preview seals and its confirmation repeats. */
const pauseConfirmation = {
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  validUntil: at,
};

/** A person previews a pause at the goal revision they read, then confirms that exact preview. */
export const sessionPausePreviewParametersEffectSchema =
  Schema.Struct(pauseChange);
export const sessionPauseConfirmParametersEffectSchema = Schema.Struct({
  ...pauseChange,
  ...pauseConfirmation,
});
/** The goal and the running turns a confirmation would pause and interrupt, sealed for it. */
export const sessionPausePreviewResultEffectSchema = Schema.Struct({
  ...pauseChange,
  ...pauseConfirmation,
  goal: sessionGoalEffectSchema,
  method: Schema.Literal("session.pause.preview"),
  turns: pauseTurns,
});
export const sessionPauseConfirmResultEffectSchema = Schema.Struct({
  ...mutation,
  expectedRevision: revision,
  goal: sessionGoalEffectSchema,
  interrupted: pauseTurns,
  method: Schema.Literal("session.pause.confirm"),
}).check(goalChange);

export const goalUpdateResultEffectSchema = updating.check(goalChange);
export const goalMarkResultEffectSchema = marking.check(goalChange);
export const goalTransitionResultEffectSchema = transitioning.check(goalChange);
export const goalClearResultEffectSchema = clearing.check(
  Schema.makeFilter((value) => {
    const target = clearTarget(value);
    return (
      receiptMatches({ ...value, target }) &&
      advancedByOne({ ...value, target })
    );
  }),
);
/**
 * One version of a goal: the time a set or an update made it, its text and
 * its definition of done. `setBy` names the actor; a goal set before the Node kept
 * versions has none.
 */
const goalVersionRecord = Schema.Struct({
  digest,
  dod: Schema.Array(goalDodEntry).check(Schema.isMaxLength(MAX_GOAL_DOD_LINES)),
  setAt: at,
  setBy: Schema.optional(id),
  text: goalText,
  version: goalVersion,
});

/**
 * `revision` is the record's revision, also after a clear; `null` means the
 * Session never had a goal. `goal` is `null` after a clear. `history`, when
 * asked for, lists the newest versions first; a clear keeps them, and
 * `goal.version` names the current one.
 */
export const goalShowResultEffectSchema = Schema.Struct({
  goal: Schema.NullOr(sessionGoalEffectSchema),
  history: Schema.optional(
    Schema.Array(goalVersionRecord).check(Schema.isMaxLength(MAX_GOAL_HISTORY)),
  ),
  method: Schema.Literal("goal.show"),
  revision: Schema.NullOr(revision),
  sessionId: id,
}).check(
  Schema.makeFilter(
    (value) =>
      value.goal === null ||
      (value.goal.sessionId === value.sessionId &&
        value.goal.revision === value.revision),
    { expected: "the goal of the requested Session at the record's revision" },
  ),
);

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * One goal as `goal.list` carries it: the start of its text on one line
 * (`goal.show` reads the whole goal), its count of definition-of-done lines
 * and the count a person or the parent marked done.
 */
const goalListItem = Schema.Struct({
  budget: Schema.NullOr(goalBudget),
  dod: Schema.Struct({ done: count, total: count }),
  revision,
  sessionId: id,
  setAt: at,
  state: goalState,
  text: Schema.String.check(
    Schema.isBetweenLength(1, SESSION_LIST_GOAL_PREVIEW_LENGTH),
  ),
  version: goalVersion,
});

/** The goals the reader may read, the newest set first. */
export const goalListResultEffectSchema = Schema.Struct({
  items: Schema.Array(goalListItem).check(Schema.isMaxLength(MAX_GOAL_LIST)),
  method: Schema.Literal("goal.list"),
  projectId: id,
});

/**
 * The payload of `goal.changed`, one per mutation. It never carries the text:
 * a reader that may read the goal calls `goal.show`. `previousRevision` is
 * `null` for the Session's first goal alone, whose revision is 1; every other
 * change is one revision past its previous one. `digest` names the text the
 * change left in place and is `null` after a clear. `state` is the state a
 * transition moved the goal to, and `line` the line a mark marked; no other
 * change carries either.
 */
export const goalChangedEffectSchema = Schema.Struct({
  change: Schema.Literals([
    "set",
    "updated",
    "cleared",
    "marked",
    "transitioned",
  ]),
  digest: Schema.NullOr(digest),
  line: Schema.optional(lineNumber),
  previousRevision: Schema.NullOr(revision),
  revision,
  sessionId: id,
  state: Schema.optional(goalState),
}).check(
  Schema.makeFilter(
    (payload) =>
      (payload.change === "marked") === (payload.line !== undefined) &&
      (payload.change === "transitioned") === (payload.state !== undefined),
    {
      expected: "a line with a mark alone and a state with a transition alone",
    },
  ),
  Schema.makeFilter(
    (payload) => (payload.change === "cleared") === (payload.digest === null),
    { expected: "a digest with every change but a clear" },
  ),
  Schema.makeFilter(
    (payload) =>
      payload.previousRevision === null
        ? payload.change === "set" && payload.revision === "1"
        : BigInt(payload.revision) === BigInt(payload.previousRevision) + 1n,
    {
      expected:
        "a first set at revision 1, or a revision one past the previous one",
    },
  ),
);

export const goalRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("goal.set"),
    parameters: goalSetParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("goal.show"),
    parameters: goalShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("goal.list"),
    parameters: goalListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("goal.update"),
    parameters: goalUpdateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("goal.clear"),
    parameters: goalClearParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("goal.mark"),
    parameters: goalMarkParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("goal.transition"),
    parameters: goalTransitionParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.pause.preview"),
    parameters: sessionPausePreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.pause.confirm"),
    parameters: sessionPauseConfirmParametersEffectSchema,
  }),
]);
export const goalResultEffectSchema = Schema.Union([
  goalSetResultEffectSchema,
  goalShowResultEffectSchema,
  goalListResultEffectSchema,
  goalUpdateResultEffectSchema,
  goalClearResultEffectSchema,
  goalMarkResultEffectSchema,
  goalTransitionResultEffectSchema,
  sessionPausePreviewResultEffectSchema,
  sessionPauseConfirmResultEffectSchema,
]);

/** The states goal-drift detection raises on a Session (DRIFT, D-353). */
export const GOAL_DRIFT_KINDS = ["drift", "stall", "waiting"] as const;
/** The rule that raised a state: W1 waiting, S1 a quiet stall, S2 a silent running turn, D1 drift. */
export const GOAL_DRIFT_RULES = ["D1", "S1", "S2", "W1"] as const;

/**
 * The payload of `drift.raised` and `drift.settled`: the Session, the state
 * and the rule that raised it. Ids and kinds alone; never a path, a command or
 * a text.
 */
export const goalDriftChangedEffectSchema = Schema.Struct({
  kind: Schema.Literals(GOAL_DRIFT_KINDS),
  rule: Schema.Literals(GOAL_DRIFT_RULES),
  sessionId: id,
});
