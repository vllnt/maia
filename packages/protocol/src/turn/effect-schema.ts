import * as Schema from "effect/Schema";

import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope-effect-schema.js";
import { SESSION_EVENT_SCHEMA_VERSION } from "../session/version.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

import { MAX_TURN_INPUT_BYTES, MAX_TURN_RESPONSE_BYTES } from "./policy.js";
import { TURN_SCHEMA_VERSION } from "./version.js";

const utf8 = new TextEncoder();

const boundedUtf8 = (maximumBytes: number, expected: string) =>
  Schema.String.check(
    Schema.isMinLength(1),
    Schema.makeFilter(
      (value) => utf8.encode(value).byteLength <= maximumBytes,
      {
        expected,
      },
    ),
  );

const turnInputTextEffectSchema = boundedUtf8(
  MAX_TURN_INPUT_BYTES,
  "turn input encoded as at most 16384 UTF-8 bytes",
);
const turnResponseTextEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) => utf8.encode(value).byteLength <= MAX_TURN_RESPONSE_BYTES,
    { expected: "turn response encoded as at most 32768 UTF-8 bytes" },
  ),
);
const digestEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/u),
);
const tokenCountEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);

export const turnTokenUsageEffectSchema = Schema.Struct({
  cachedInputTokens: tokenCountEffectSchema,
  inputTokens: tokenCountEffectSchema,
  outputTokens: tokenCountEffectSchema,
  reasoningOutputTokens: tokenCountEffectSchema,
  totalTokens: tokenCountEffectSchema,
});

export const turnInputEffectSchema = Schema.Struct({
  text: turnInputTextEffectSchema,
  type: Schema.Literal("text"),
});

const turnBaseFields = {
  createdAt: recordedAtEffectSchema,
  id: protocolIdentifierEffectSchema,
  input: turnInputEffectSchema,
  revision: aggregateRevisionEffectSchema,
  schemaVersion: Schema.Literal(TURN_SCHEMA_VERSION),
  sessionId: protocolIdentifierEffectSchema,
  sessionRevision: aggregateRevisionEffectSchema,
  updatedAt: recordedAtEffectSchema,
} as const;

const queuedTurnEffectSchema = Schema.Struct({
  ...turnBaseFields,
  state: Schema.Literal("queued"),
});
const dispatchingTurnEffectSchema = Schema.Struct({
  ...turnBaseFields,
  state: Schema.Literal("dispatching"),
});
const runningTurnEffectSchema = Schema.Struct({
  ...turnBaseFields,
  state: Schema.Literal("running"),
});
const completedTurnEffectSchema = Schema.Struct({
  ...turnBaseFields,
  responseText: turnResponseTextEffectSchema,
  state: Schema.Literal("completed"),
  tokenUsage: Schema.optional(turnTokenUsageEffectSchema),
});
const failedTurnEffectSchema = Schema.Struct({
  ...turnBaseFields,
  failureReason: Schema.Literals([
    "approval_required",
    "repository_changed",
    "runtime_failed",
    "turn_rejected",
  ]),
  state: Schema.Literal("failed"),
});
const unknownTurnEffectSchema = Schema.Struct({
  ...turnBaseFields,
  failureReason: Schema.Literals([
    "output_limit_exceeded",
    "protocol_invalid",
    "runtime_exited",
    "turn_deadline_exceeded",
  ]),
  state: Schema.Literal("outcome-unknown"),
});
const interruptedTurnEffectSchema = Schema.Struct({
  ...turnBaseFields,
  state: Schema.Literal("interrupted"),
});

export const turnEffectSchema = Schema.Union([
  queuedTurnEffectSchema,
  dispatchingTurnEffectSchema,
  runningTurnEffectSchema,
  completedTurnEffectSchema,
  failedTurnEffectSchema,
  unknownTurnEffectSchema,
  interruptedTurnEffectSchema,
]);

const sessionTurnEventBaseFields = {
  commandId: protocolIdentifierEffectSchema,
  globalCursor: aggregateRevisionEffectSchema,
  recordedAt: recordedAtEffectSchema,
  schemaVersion: Schema.Literal(SESSION_EVENT_SCHEMA_VERSION),
  sessionCursor: aggregateRevisionEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
} as const;
const turnRuntimePayload = (fields: Readonly<Record<string, Schema.Top>>) =>
  Schema.Union([
    Schema.Struct({
      ...fields,
      profile: Schema.Literal("codex"),
      runtime: Schema.Literal("codex"),
      turnId: protocolIdentifierEffectSchema,
    }),
    Schema.Struct({
      ...fields,
      profile: Schema.Literal("pi-rpc"),
      runtime: Schema.Literal("pi"),
      turnId: protocolIdentifierEffectSchema,
    }),
  ]);

export const turnQueuedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.queued"),
  payload: turnRuntimePayload({
    inputDigest: digestEffectSchema,
  }),
});
export const turnDispatchingEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.dispatching"),
  payload: turnRuntimePayload({}),
});
export const turnStartedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.started"),
  payload: turnRuntimePayload({}),
});
export const turnCompletedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.completed"),
  payload: turnRuntimePayload({
    outputDigest: digestEffectSchema,
    tokenUsage: Schema.optional(turnTokenUsageEffectSchema),
  }),
});
export const turnInterruptedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.interrupted"),
  payload: turnRuntimePayload({}),
});
export const turnFailedEventEffectSchema = Schema.Struct({
  ...sessionTurnEventBaseFields,
  eventType: Schema.Literal("turn.failed"),
  payload: turnRuntimePayload({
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

export const turnInterruptParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: aggregateRevisionEffectSchema,
  turnId: protocolIdentifierEffectSchema,
});
export const turnSendParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: aggregateRevisionEffectSchema,
  input: turnInputEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
});
export const turnShowParametersEffectSchema = Schema.Struct({
  turnId: protocolIdentifierEffectSchema,
});
export const turnInterruptResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("turn.interrupt"),
  receipt: commandReceiptEffectSchema,
  turn: turnEffectSchema,
});
export const turnSendResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("turn.send"),
  receipt: commandReceiptEffectSchema,
  turn: turnEffectSchema,
});
export const turnShowResultEffectSchema = Schema.Struct({
  method: Schema.Literal("turn.show"),
  turn: turnEffectSchema,
});

export const turnRequestPayloadEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("turn.interrupt"),
    parameters: turnInterruptParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("turn.send"),
    parameters: turnSendParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("turn.show"),
    parameters: turnShowParametersEffectSchema,
  }),
]);

export const turnSuccessResultEffectSchema = Schema.Union([
  turnInterruptResultEffectSchema,
  turnSendResultEffectSchema,
  turnShowResultEffectSchema,
]);
