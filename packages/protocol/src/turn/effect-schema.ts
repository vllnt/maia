import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  failureDetailEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

import {
  MAX_SESSION_PENDING_TURNS,
  MAX_TURN_INPUT_BYTES,
  MAX_TURN_QUEUE_PREVIEW_BYTES,
  MAX_TURN_RESPONSE_BYTES,
  MAX_TURN_WAIT_IDS,
  MAX_TURN_WAIT_MILLISECONDS,
} from "./policy.js";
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

export const turnInputTextEffectSchema = boundedUtf8(
  MAX_TURN_INPUT_BYTES,
  "turn input encoded as at most 16384 UTF-8 bytes",
);
const turnResponseTextEffectSchema = Schema.String.check(
  Schema.makeFilter(
    (value) => utf8.encode(value).byteLength <= MAX_TURN_RESPONSE_BYTES,
    { expected: "turn response encoded as at most 32768 UTF-8 bytes" },
  ),
);
const tokenCountEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);

const contextWindowEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
);

export const turnTokenUsageEffectSchema = Schema.Struct({
  cachedInputTokens: tokenCountEffectSchema,
  /** The input tokens of the turn's last model call: the context in use. */
  contextTokens: Schema.optional(tokenCountEffectSchema),
  /** The model's context window in tokens, reported with `contextTokens` or not at all. */
  contextWindow: Schema.optional(contextWindowEffectSchema),
  inputTokens: tokenCountEffectSchema,
  /** Model calls the runtime reported for the turn; absent when it reported none. */
  modelCallCount: Schema.optional(tokenCountEffectSchema),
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
  /** What the runtime reported, when it said why the turn failed. */
  failure: Schema.optional(failureDetailEffectSchema),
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
  failure: Schema.optional(failureDetailEffectSchema),
  failureReason: Schema.Literals([
    "output_limit_exceeded",
    "protocol_invalid",
    "runtime_exited",
    "turn_deadline_exceeded",
  ]),
  state: Schema.Literal("outcome-unknown"),
});
/** Why a turn failed or ended with an unknown outcome. */
export const turnFailureReasonEffectSchema = Schema.Union([
  failedTurnEffectSchema.fields.failureReason,
  unknownTurnEffectSchema.fields.failureReason,
]);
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
/**
 * What a person repeats to confirm a steer: the preview's digest and proof,
 * bound to the turn, the new input and the Session revision it saw. Its command
 * ID leaves room for the Node's derived `.send` and `.interrupt` steps.
 */
const turnSteerConfirmation = {
  commandId: protocolIdentifierEffectSchema.check(Schema.isMaxLength(118)),
  expectedRevision: aggregateRevisionEffectSchema,
  input: turnInputEffectSchema,
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  turnId: protocolIdentifierEffectSchema,
  validUntil: recordedAtEffectSchema,
};
/** A steer names the turn and Session revision, as an interrupt does. */
export const turnSteerPreviewParametersEffectSchema = Schema.Struct({
  commandId: turnSteerConfirmation.commandId,
  expectedRevision: turnSteerConfirmation.expectedRevision,
  input: turnInputEffectSchema,
  turnId: turnSteerConfirmation.turnId,
});
export const turnSteerConfirmParametersEffectSchema = Schema.Struct(
  turnSteerConfirmation,
);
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
/** How the executor takes a steer; `interrupt-restart` discards the running turn's in-flight work. */
const turnSteerPathEffectSchema = Schema.Literals([
  "interrupt-restart",
  "native",
]);
/** What a steer will do, and the path it takes; the confirmation sends nothing before it. */
export const turnSteerPreviewResultEffectSchema = Schema.Struct({
  ...turnSteerConfirmation,
  method: Schema.Literal("turn.steer.preview"),
  path: turnSteerPathEffectSchema,
});
/** `path` says how the executor took the steer. On `interrupt-restart`, `source` is the interrupted turn and `turn` the one with the new input; on `native` both are the running turn that took it. `receipt` is the steer's own. */
export const turnSteerConfirmResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("turn.steer.confirm"),
  path: turnSteerPathEffectSchema,
  receipt: commandReceiptEffectSchema,
  source: turnEffectSchema,
  turn: turnEffectSchema,
});

export const turnWaitParametersEffectSchema = Schema.Struct({
  mode: Schema.Literals(["all", "any"]),
  turnIds: Schema.Array(protocolIdentifierEffectSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_TURN_WAIT_IDS),
  ),
  waitMilliseconds: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(MAX_TURN_WAIT_MILLISECONDS),
  ),
});

/** A turn's settlement without its text; `turn show` returns the content. */
/** Where a turn is: waiting, in flight, or how it ended. */
export const turnStateEffectSchema = Schema.Literals([
  "queued",
  "dispatching",
  "running",
  "completed",
  "failed",
  "outcome-unknown",
  "interrupted",
]);

const turnWaitItemEffectSchema = Schema.Struct({
  failure: Schema.optional(failureDetailEffectSchema),
  failureReason: Schema.optional(
    Schema.Literals([
      "approval_required",
      "output_limit_exceeded",
      "protocol_invalid",
      "repository_changed",
      "runtime_exited",
      "runtime_failed",
      "turn_deadline_exceeded",
      "turn_rejected",
    ]),
  ),
  id: protocolIdentifierEffectSchema,
  revision: aggregateRevisionEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
  state: turnStateEffectSchema,
  updatedAt: recordedAtEffectSchema,
});

export const turnWaitResultEffectSchema = Schema.Struct({
  method: Schema.Literal("turn.wait"),
  satisfied: Schema.Boolean,
  turns: Schema.Array(turnWaitItemEffectSchema).check(
    Schema.isMaxLength(MAX_TURN_WAIT_IDS),
  ),
});

export const turnCancelParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  /** The queued turn's own revision, as `turn.queue.list` shows it. */
  expectedRevision: aggregateRevisionEffectSchema,
  turnId: protocolIdentifierEffectSchema,
});
export const turnCancelResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("turn.cancel"),
  /**
   * `cancelled`: the turn sat in the queue and now ends failed as
   * `turn_rejected`. `already_dispatched`: the turn left the queue first
   * (dispatching, running or past it), so the cancel changed nothing and `turn`
   * shows where the turn stands. Both carry a receipt, and a replay returns the
   * same one.
   */
  outcome: Schema.Literals(["cancelled", "already_dispatched"]),
  receipt: commandReceiptEffectSchema,
  turn: turnEffectSchema,
});

export const turnQueueListParametersEffectSchema = Schema.Struct({
  sessionId: protocolIdentifierEffectSchema,
});
export const turnQueueListResultEffectSchema = Schema.Struct({
  /** The turn now dispatching or running; absent when none is. */
  activeTurn: Schema.optional(
    Schema.Struct({
      id: protocolIdentifierEffectSchema,
      revision: aggregateRevisionEffectSchema,
      state: Schema.Literals(["dispatching", "running"]),
    }),
  ),
  method: Schema.Literal("turn.queue.list"),
  /** Queued turns in dispatch order; `turn.show` returns a turn's full input. */
  queue: Schema.Array(
    Schema.Struct({
      createdAt: recordedAtEffectSchema,
      id: protocolIdentifierEffectSchema,
      inputPreview: Schema.String.check(
        Schema.makeFilter(
          (value) =>
            utf8.encode(value).byteLength <= MAX_TURN_QUEUE_PREVIEW_BYTES,
          { expected: "preview encoded as at most 160 UTF-8 bytes" },
        ),
      ),
      position: Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(1),
        Schema.isLessThanOrEqualTo(MAX_SESSION_PENDING_TURNS),
      ),
      revision: aggregateRevisionEffectSchema,
    }),
  ).check(Schema.isMaxLength(MAX_SESSION_PENDING_TURNS)),
  sessionId: protocolIdentifierEffectSchema,
});

export const turnRequestPayloadEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("turn.cancel"),
    parameters: turnCancelParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("turn.queue.list"),
    parameters: turnQueueListParametersEffectSchema,
  }),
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
  Schema.Struct({
    method: Schema.Literal("turn.steer.confirm"),
    parameters: turnSteerConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("turn.steer.preview"),
    parameters: turnSteerPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("turn.wait"),
    parameters: turnWaitParametersEffectSchema,
  }),
]);

export const turnSuccessResultEffectSchema = Schema.Union([
  turnCancelResultEffectSchema,
  turnQueueListResultEffectSchema,
  turnInterruptResultEffectSchema,
  turnSendResultEffectSchema,
  turnShowResultEffectSchema,
  turnSteerConfirmResultEffectSchema,
  turnSteerPreviewResultEffectSchema,
  turnWaitResultEffectSchema,
]);
