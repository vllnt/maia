import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { connectionModelIdEffectSchema } from "../connection/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  failureDetailEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

import {
  base64Length,
  isPlainTurnAttachmentName,
  MAX_SESSION_PENDING_TURNS,
  MAX_TURN_ATTACHMENT_BYTES,
  MAX_TURN_ATTACHMENT_NAME_LENGTH,
  MAX_TURN_ATTACHMENTS,
  MAX_TURN_INPUT_BYTES,
  MAX_TURN_QUEUE_PREVIEW_BYTES,
  MAX_TURN_RESPONSE_BYTES,
  MAX_TURN_WAIT_IDS,
  MAX_TURN_WAIT_MILLISECONDS,
  TURN_ATTACHMENT_MEDIA_TYPES,
  TURN_ATTACHMENT_TEXT_MEDIA_TYPES,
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

/**
 * The executor that ran a turn, by its registered ID. The Session scope
 * holds the same pattern but imports this scope, so this scope keeps a copy.
 */
const turnHarnessEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,62}$/u),
);

/** A cost in US dollars, as a vendor reported it. */
const reportedCostUsdEffectSchema = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
);

const contextWindowEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
);

export const turnTokenUsageEffectSchema = Schema.Struct({
  cachedInputTokens: tokenCountEffectSchema,
  /**
   * Input tokens the runtime wrote to its prompt cache, kept apart from the
   * reads in `cachedInputTokens`; `inputTokens` counts both. Absent when the
   * runtime reported no cache writes.
   */
  cacheWriteTokens: Schema.optional(tokenCountEffectSchema),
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

/** A file name for display: the Node never opens a path from it, so it holds no separator or control character. */
export const turnAttachmentNameEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_TURN_ATTACHMENT_NAME_LENGTH),
  Schema.makeFilter(isPlainTurnAttachmentName, {
    expected: "a file name with no path separator or control character",
  }),
);

const turnAttachmentSizeEffectSchema = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_TURN_ATTACHMENT_BYTES, minimum: 1 }),
);

/** The SHA-256 digest of an attachment's bytes, as lowercase hex. */
export const turnAttachmentDigestEffectSchema = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/u),
);

/** The pages and drawings one message carried, each named by the digest of its bytes. */
export const turnAttachmentFileReferencesEffectSchema = Schema.Array(
  Schema.Struct({
    mediaType: Schema.Literals(TURN_ATTACHMENT_TEXT_MEDIA_TYPES),
    name: turnAttachmentNameEffectSchema,
    sha256: turnAttachmentDigestEffectSchema,
  }),
).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_TURN_ATTACHMENTS));

/** What a turn keeps of an attachment; the bytes stay in the Session's store. */
export const turnAttachmentEffectSchema = Schema.Struct({
  byteLength: turnAttachmentSizeEffectSchema,
  mediaType: Schema.Literals(TURN_ATTACHMENT_MEDIA_TYPES),
  name: turnAttachmentNameEffectSchema,
  sha256: turnAttachmentDigestEffectSchema,
});

/** An attachment's bytes as padded base64 text. */
const turnAttachmentDataEffectSchema = Schema.String.check(
  Schema.isBetweenLength(4, base64Length(MAX_TURN_ATTACHMENT_BYTES)),
  Schema.isPattern(/^[A-Za-z0-9+/]*={0,2}$/u),
  Schema.makeFilter((value) => value.length % 4 === 0, {
    expected: "base64 text padded to a multiple of 4 characters",
  }),
);

/**
 * A file as `turn.send` carries it. The type is a media type the Node's
 * allow-list judges, so a disallowed type is a typed refusal, not a malformed
 * request.
 */
export const turnAttachmentUploadEffectSchema = Schema.Struct({
  data: turnAttachmentDataEffectSchema,
  mediaType: Schema.String.check(
    Schema.isPattern(
      /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/u,
    ),
  ),
  name: turnAttachmentNameEffectSchema,
});

const turnBaseFields = {
  /** The files sent with the turn; absent when it carried none. */
  attachments: Schema.optional(
    Schema.Array(turnAttachmentEffectSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_TURN_ATTACHMENTS),
    ),
  ),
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
  /** The executor that ran the turn; absent for a Session bound to none. */
  harness: Schema.optional(turnHarnessEffectSchema),
  /** The model that answered, as the runtime reported it, else the Session's chosen model; absent when the Node has neither. */
  model: Schema.optional(connectionModelIdEffectSchema),
  /** The turn's cost as the vendor reported it; absent when it reported none. */
  reportedCostUsd: Schema.optional(reportedCostUsdEffectSchema),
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
/**
 * The longest command ID of a message that may interrupt the running turn:
 * it leaves room for the `.interrupt` step the Node derives from it.
 */
const MAX_INTERRUPTING_COMMAND_ID_LENGTH = 118;
/**
 * When a message reaches its Session. `queue` waits behind the running turn
 * and the turns already queued. `now` goes to the running turn: its executor
 * takes the text into that turn where it can steer, and otherwise the Node
 * interrupts the turn and runs the message next, ahead of the queue. With no
 * turn running, both start the message at once.
 */
export const turnDeliveryModeEffectSchema = Schema.Literals(["queue", "now"]);
export const turnSendParametersEffectSchema = Schema.Struct({
  /** Files for the turn, within the limits `turn.attachment.policy` reports. */
  attachments: Schema.optional(
    Schema.Array(turnAttachmentUploadEffectSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_TURN_ATTACHMENTS),
    ),
  ),
  /** With `delivery: "now"` it holds at most 118 characters. */
  commandId: protocolIdentifierEffectSchema,
  /** Absent means `queue`. */
  delivery: Schema.optional(turnDeliveryModeEffectSchema),
  expectedRevision: aggregateRevisionEffectSchema,
  input: turnInputEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
}).check(
  Schema.makeFilter(
    ({ commandId, delivery }) =>
      delivery !== "now" ||
      commandId.length <= MAX_INTERRUPTING_COMMAND_ID_LENGTH,
    {
      expected: 'a command ID of at most 118 characters with delivery "now"',
    },
  ),
);
export const turnShowParametersEffectSchema = Schema.Struct({
  turnId: protocolIdentifierEffectSchema,
});
export const turnAttachmentPolicyParametersEffectSchema = Schema.Struct({
  sessionId: protocolIdentifierEffectSchema,
});
/** One file a turn of the Session carried, named by the digest of its bytes. */
export const turnAttachmentReadParametersEffectSchema = Schema.Struct({
  sessionId: protocolIdentifierEffectSchema,
  sha256: turnAttachmentDigestEffectSchema,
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
/** How the executor takes a steer; `interrupt-restart` discards the running turn's in-flight work. */
const turnSteerPathEffectSchema = Schema.Literals([
  "interrupt-restart",
  "native",
]);
/**
 * `delivery` says whether the command was new or a replay. `path` and
 * `sourceTurnId` are present when the message reached a running turn with
 * `delivery: "now"`, and `sourceTurnId` names that turn. On `native` it took
 * the text and `turn` is that same turn, since no new turn exists. On
 * `interrupt-restart` the Node interrupted it and `turn` is the new turn,
 * first in the queue. Without `path`, `turn` is the new queued turn.
 */
export const turnSendResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("turn.send"),
  path: Schema.optional(turnSteerPathEffectSchema),
  receipt: commandReceiptEffectSchema,
  sourceTurnId: Schema.optional(protocolIdentifierEffectSchema),
  turn: turnEffectSchema,
});
export const turnShowResultEffectSchema = Schema.Struct({
  method: Schema.Literal("turn.show"),
  turn: turnEffectSchema,
});
/**
 * What the Session's next send may carry. `accepted` is false when its
 * executor declares no `attachments`, whatever the limits are; the limits are
 * the Node's two settings, read before a client sends any file.
 */
export const turnAttachmentPolicyResultEffectSchema = Schema.Struct({
  accepted: Schema.Boolean,
  maxBytes: turnAttachmentSizeEffectSchema,
  mediaTypes: Schema.Array(Schema.Literals(TURN_ATTACHMENT_MEDIA_TYPES)).check(
    Schema.isMaxLength(TURN_ATTACHMENT_MEDIA_TYPES.length),
  ),
  method: Schema.Literal("turn.attachment.policy"),
  sessionId: protocolIdentifierEffectSchema,
});
/** A file a turn of the Session carried: what the turn shows of it, and its bytes. */
export const turnAttachmentReadResultEffectSchema = Schema.Struct({
  attachment: turnAttachmentEffectSchema,
  data: turnAttachmentDataEffectSchema,
  method: Schema.Literal("turn.attachment.read"),
  sessionId: protocolIdentifierEffectSchema,
});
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

/**
 * The longest command ID of a promote: it leaves room for the `.now` send the
 * Node derives from it, and for that send's own `.interrupt` step.
 */
const MAX_PROMOTE_COMMAND_ID_LENGTH = MAX_INTERRUPTING_COMMAND_ID_LENGTH - 4;
export const turnQueuePromoteParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema.check(
    Schema.isMaxLength(MAX_PROMOTE_COMMAND_ID_LENGTH),
  ),
  /** The queued turn's own revision, as `turn.queue.list` shows it. */
  expectedRevision: aggregateRevisionEffectSchema,
  turnId: protocolIdentifierEffectSchema,
});
export const turnQueuePromoteResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("turn.queue.promote"),
  /**
   * `promoted`: the turn sat in the queue and now goes as `delivery: "now"`
   * does. `already_dispatched`: the turn left the queue first (dispatching,
   * running or past it), so the promote changed nothing. Both carry a
   * receipt, and a replay returns the same one.
   */
  outcome: Schema.Literals(["promoted", "already_dispatched"]),
  /**
   * How the promote reached the running turn, which `sourceTurnId` names.
   * `native`: the turn left the queue as `completed` and its text went to
   * the running turn as a `delivery: "now"` send does, under the command ID
   * `<commandId>.now`. `interrupt-restart`: the Node interrupted the running
   * turn and this turn runs next. Either way the text runs once. Both are
   * absent when none was running, and the turn then starts first.
   */
  path: Schema.optional(turnSteerPathEffectSchema),
  receipt: commandReceiptEffectSchema,
  sourceTurnId: Schema.optional(protocolIdentifierEffectSchema),
  /** The turn the promote named, as it stands now. */
  turn: turnEffectSchema,
});

export const turnQueueEditParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  /** The queued turn's own revision, as `turn.queue.list` shows it. */
  expectedRevision: aggregateRevisionEffectSchema,
  /** The text that replaces the queued turn's; its files and its place in the queue stay. */
  input: turnInputEffectSchema,
  turnId: protocolIdentifierEffectSchema,
});
/** `turn` is the queued turn with its new text and revision. The Node refuses a turn that left the queue with `turn_not_queued`. */
export const turnQueueEditResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("turn.queue.edit"),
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
    method: Schema.Literal("turn.attachment.policy"),
    parameters: turnAttachmentPolicyParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("turn.attachment.read"),
    parameters: turnAttachmentReadParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("turn.cancel"),
    parameters: turnCancelParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("turn.queue.edit"),
    parameters: turnQueueEditParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("turn.queue.list"),
    parameters: turnQueueListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("turn.queue.promote"),
    parameters: turnQueuePromoteParametersEffectSchema,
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
  turnAttachmentPolicyResultEffectSchema,
  turnAttachmentReadResultEffectSchema,
  turnCancelResultEffectSchema,
  turnQueueEditResultEffectSchema,
  turnQueueListResultEffectSchema,
  turnQueuePromoteResultEffectSchema,
  turnInterruptResultEffectSchema,
  turnSendResultEffectSchema,
  turnShowResultEffectSchema,
  turnSteerConfirmResultEffectSchema,
  turnSteerPreviewResultEffectSchema,
  turnWaitResultEffectSchema,
]);
