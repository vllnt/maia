import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema as at,
} from "../envelope/effect-schema.js";

/** The most UTF-8 bytes a goal's text may hold. */
export const MAX_GOAL_TEXT_BYTES = 131_072;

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

/**
 * The goal a Session works toward. `revision` counts the Session's goal
 * record: the first goal is 1, every set, update and clear advances it by one,
 * and a clear never resets it. `digest` is the SHA-256 of the UTF-8 text.
 */
export const sessionGoalEffectSchema = Schema.Struct({
  digest,
  revision,
  sessionId: id,
  setAt: at,
  text: goalText,
});

export const goalSetParametersEffectSchema = Schema.Struct({
  commandId: id,
  sessionId: id,
  text: goalText,
});
export const goalShowParametersEffectSchema = Schema.Struct({
  sessionId: id,
});
export const goalUpdateParametersEffectSchema = Schema.Struct({
  commandId: id,
  expectedRevision: revision,
  sessionId: id,
  text: goalText,
});
export const goalClearParametersEffectSchema = Schema.Struct({
  commandId: id,
  expectedRevision: revision,
  sessionId: id,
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
  type: "session-goal",
});
const clearTarget = (value: {
  readonly revision: string;
  readonly sessionId: string;
}) => ({
  id: value.sessionId,
  revision: value.revision,
  type: "session-goal",
});

export const goalSetResultEffectSchema = setting.check(
  Schema.makeFilter((value) =>
    receiptMatches({ ...value, target: goalTarget(value) }),
  ),
);
export const goalUpdateResultEffectSchema = updating.check(
  Schema.makeFilter((value) => {
    const target = goalTarget(value);
    return (
      receiptMatches({ ...value, target }) &&
      advancedByOne({ ...value, target })
    );
  }),
);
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
 * `revision` is the record's revision, also after a clear; `null` means the
 * Session never had a goal. `goal` is `null` after a clear.
 */
export const goalShowResultEffectSchema = Schema.Struct({
  goal: Schema.NullOr(sessionGoalEffectSchema),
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

/**
 * The payload of `goal.changed`, one per mutation. It never carries the text:
 * a reader that may read the goal calls `goal.show`. `previousRevision` is
 * `null` for the Session's first goal alone, whose revision is 1; every other
 * change is one revision past its previous one. `digest` names the text the
 * change left in place and is `null` after a clear.
 */
export const goalChangedEffectSchema = Schema.Struct({
  change: Schema.Literals(["set", "updated", "cleared"]),
  digest: Schema.NullOr(digest),
  previousRevision: Schema.NullOr(revision),
  revision,
  sessionId: id,
}).check(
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
    method: Schema.Literal("goal.update"),
    parameters: goalUpdateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("goal.clear"),
    parameters: goalClearParametersEffectSchema,
  }),
]);
export const goalResultEffectSchema = Schema.Union([
  goalSetResultEffectSchema,
  goalShowResultEffectSchema,
  goalUpdateResultEffectSchema,
  goalClearResultEffectSchema,
]);
