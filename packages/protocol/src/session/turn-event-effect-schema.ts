import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  failureDetailEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { turnTokenUsageEffectSchema } from "../turn/effect-schema.js";

import { SESSION_EVENT_SCHEMA_VERSION } from "./policy/index.js";

const digestEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/u),
);

export const sessionUsageLimitEffectSchema = Schema.Struct({
  replayable: Schema.Boolean,
  resetAt: Schema.optional(recordedAtEffectSchema),
  snoozed: Schema.Boolean,
  turnId: protocolIdentifierEffectSchema,
});

export const sessionUsageLimitSetParametersEffectSchema = Schema.Struct({
  action: Schema.Literals(["at-reset", "resume-now", "snooze"]),
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: aggregateRevisionEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
});

export const sessionUsageLimitSetResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.usage-limit.set"),
  receipt: commandReceiptEffectSchema,
  session: Schema.Struct({
    id: protocolIdentifierEffectSchema,
    revision: aggregateRevisionEffectSchema,
    usageLimit: sessionUsageLimitEffectSchema,
  }),
}).check(
  Schema.makeFilter(
    (result) =>
      result.receipt.method === result.method &&
      result.receipt.target.type === "session" &&
      result.receipt.target.id === result.session.id,
    { expected: "a Session matching its usage-limit receipt" },
  ),
);

const sessionTurnEventBaseFields = {
  commandId: protocolIdentifierEffectSchema,
  globalCursor: aggregateRevisionEffectSchema,
  recordedAt: recordedAtEffectSchema,
  schemaVersion: Schema.Literal(SESSION_EVENT_SCHEMA_VERSION),
  sessionCursor: aggregateRevisionEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
} as const;

/** A Session event: its type, the shared cursors and one payload. */
export const sessionEventWithPayloadEffectSchema = <
  const TEventType extends string,
  TPayload extends Schema.Top,
>(
  eventType: TEventType,
  payload: TPayload,
) =>
  Schema.Struct({
    ...sessionTurnEventBaseFields,
    eventType: Schema.Literal(eventType),
    payload,
  });

const turnEventPayload = <const TFields extends Schema.Struct.Fields>(
  fields: TFields,
) =>
  Schema.Struct({
    ...fields,
    turnId: protocolIdentifierEffectSchema,
  });

const turnQueuedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.queued"),
  payload: turnEventPayload({
    inputDigest: digestEffectSchema,
    /** Set when a turn a Node stop cut queues again to continue as itself; the digest is then the resume note's. */
    resumed: Schema.optional(Schema.Literal("node_restart")),
  }),
});

const turnDispatchingEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.dispatching"),
  payload: turnEventPayload({}),
});

const turnStartedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.started"),
  payload: turnEventPayload({}),
});

const turnCompletedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.completed"),
  payload: turnEventPayload({
    outputDigest: digestEffectSchema,
    tokenUsage: Schema.optional(turnTokenUsageEffectSchema),
  }),
});

const turnInterruptedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.interrupted"),
  payload: turnEventPayload({}),
});

/**
 * A promote handed this queued turn to the running turn `sourceTurnId`, which
 * took its text: the turn ended with no answer of its own.
 */
const turnSteeredEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.steered"),
  payload: turnEventPayload({ sourceTurnId: protocolIdentifierEffectSchema }),
});

const tokenCountEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);

/**
 * The executor compacted the conversation during the turn: `auto` when it
 * did so on its own as the context filled, `manual` after a confirmed
 * `/compact`. The token counts are the context before and after, where the
 * executor reports them.
 */
const turnCompactedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.compacted"),
  payload: turnEventPayload({
    tokensAfter: Schema.optional(tokenCountEffectSchema),
    tokensBefore: Schema.optional(tokenCountEffectSchema),
    trigger: Schema.Literals(["auto", "manual"]),
  }),
});

const turnFailedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.failed"),
  payload: turnEventPayload({
    failure: Schema.optional(failureDetailEffectSchema),
    reason: Schema.Literals([
      "approval_required",
      "output_limit_exceeded",
      "protocol_invalid",
      "repository_changed",
      "runtime_exited",
      "runtime_failed",
      "turn_deadline_exceeded",
      "turn_rejected",
    ]),
    state: Schema.Literals(["failed", "outcome-unknown"]),
    usageLimit: Schema.optional(sessionUsageLimitEffectSchema),
  }),
});

export const sessionTurnEventEffectSchema = Schema.Union([
  turnQueuedEventEffectSchema,
  turnDispatchingEventEffectSchema,
  turnStartedEventEffectSchema,
  turnCompactedEventEffectSchema,
  turnCompletedEventEffectSchema,
  turnInterruptedEventEffectSchema,
  turnSteeredEventEffectSchema,
  turnFailedEventEffectSchema,
]);
