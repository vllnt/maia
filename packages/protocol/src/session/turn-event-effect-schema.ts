import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/index.js";
import { protocolIdentifierEffectSchema } from "../envelope/effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/index.js";
import { turnTokenUsageEffectSchema } from "../turn/effect-schema.js";

import { SESSION_EVENT_SCHEMA_VERSION } from "./version.js";

const digestEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/u),
);

const sessionTurnEventBaseFields = {
  commandId: protocolIdentifierEffectSchema,
  globalCursor: aggregateRevisionEffectSchema,
  recordedAt: recordedAtEffectSchema,
  schemaVersion: Schema.Literal(SESSION_EVENT_SCHEMA_VERSION),
  sessionCursor: aggregateRevisionEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
} as const;

const turnEventPayload = (fields: Readonly<Record<string, Schema.Top>>) =>
  Schema.Struct({
    ...fields,
    turnId: protocolIdentifierEffectSchema,
  });

export const turnQueuedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.queued"),
  payload: turnEventPayload({
    inputDigest: digestEffectSchema,
  }),
});

export const turnDispatchingEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.dispatching"),
  payload: turnEventPayload({}),
});

export const turnStartedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.started"),
  payload: turnEventPayload({}),
});

export const turnCompletedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.completed"),
  payload: turnEventPayload({
    outputDigest: digestEffectSchema,
    tokenUsage: Schema.optional(turnTokenUsageEffectSchema),
  }),
});

export const turnInterruptedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.interrupted"),
  payload: turnEventPayload({}),
});

export const turnFailedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.failed"),
  payload: turnEventPayload({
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
  }),
});

export const sessionTurnEventEffectSchema = Schema.Union([
  turnQueuedEventEffectSchema,
  turnDispatchingEventEffectSchema,
  turnStartedEventEffectSchema,
  turnCompletedEventEffectSchema,
  turnInterruptedEventEffectSchema,
  turnFailedEventEffectSchema,
]);
