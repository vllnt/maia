import * as Schema from "effect/Schema";

import {
  failureDetailEffectSchema,
  protocolErrorEffectSchema,
  protocolIdentifierEffectSchema as id,
  protocolVersionEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { nodeApiAuthenticationEffectSchema } from "../local-node/effect-schema.js";
import { NODE_API_SCHEMA_VERSION } from "../local-node/index.js";

import {
  MAX_SESSION_ATTACH_BATCH_RECORDS,
  MAX_SESSION_HTML_FILE_BYTES,
  MAX_SESSION_ITEM_DIFF_BYTES,
  MAX_SESSION_ITEM_EXTENSION_BYTES,
  MAX_SESSION_ITEM_FIELD_BYTES,
  MAX_SESSION_ITEM_FILE_CHANGES,
  MAX_SESSION_ITEM_HTML_BYTES,
  MAX_SESSION_ITEM_OUTPUT_BYTES,
  MAX_SESSION_ITEM_PATH_BYTES,
  MAX_SESSION_ITEM_TEXT_BYTES,
  MAX_SESSION_OPEN_ITEMS,
  SESSION_ITEM_KINDS,
  SESSION_STREAM_SCHEMA_VERSION,
} from "./policy.js";

const utf8 = new TextEncoder();
const utf8Bytes = (value: string): number => utf8.encode(value).byteLength;

const boundedText = (maximumBytes: number, minimumLength = 0) =>
  Schema.String.check(
    Schema.isMinLength(minimumLength),
    Schema.makeFilter((value) => utf8Bytes(value) <= maximumBytes, {
      expected: `a string of at most ${String(maximumBytes)} UTF-8 bytes`,
    }),
  );

const tokenCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const truncated = Schema.optional(Schema.Literal(true));

/** An owner sequence of one Session: positive and exact in a JSON number. */
export const sessionStreamSequenceEffectSchema = Schema.Int.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);
/** A position before the first record (`0`) or after an exact record. */
const sessionStreamPositionEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);

const messageItem = Schema.Struct({
  kind: Schema.Literal("message"),
  role: Schema.Literals(["assistant", "user"]),
  text: boundedText(MAX_SESSION_ITEM_TEXT_BYTES),
  truncated,
});
/** The visible summary; raw or encrypted reasoning never enters an item. */
const reasoningItem = Schema.Struct({
  kind: Schema.Literal("reasoning"),
  text: boundedText(MAX_SESSION_ITEM_TEXT_BYTES),
  truncated,
});
const toolCallItem = Schema.Struct({
  arguments: Schema.optional(boundedText(MAX_SESSION_ITEM_FIELD_BYTES)),
  kind: Schema.Literal("tool_call"),
  name: boundedText(256, 1),
  output: Schema.optional(boundedText(MAX_SESSION_ITEM_OUTPUT_BYTES)),
  truncated,
});
const commandItem = Schema.Struct({
  command: boundedText(MAX_SESSION_ITEM_FIELD_BYTES),
  exitCode: Schema.optional(Schema.Int),
  kind: Schema.Literal("command"),
  output: Schema.optional(boundedText(MAX_SESSION_ITEM_OUTPUT_BYTES)),
  truncated,
});
const fileChange = Schema.Struct({
  change: Schema.Literals(["add", "delete", "update"]),
  diff: Schema.optional(boundedText(MAX_SESSION_ITEM_DIFF_BYTES)),
  path: boundedText(MAX_SESSION_ITEM_PATH_BYTES, 1),
});
const fileChangeItem = Schema.Struct({
  changes: Schema.Array(fileChange).check(
    Schema.isMaxLength(MAX_SESSION_ITEM_FILE_CHANGES),
    Schema.makeFilter(
      (changes) =>
        changes.reduce(
          (total, change) => total + utf8Bytes(change.diff ?? ""),
          0,
        ) <= MAX_SESSION_ITEM_DIFF_BYTES,
      { expected: "file-change diffs within their byte bound" },
    ),
  ),
  kind: Schema.Literal("file_change"),
  truncated,
});
const approvalRequestItem = Schema.Struct({
  /** The Node's approval a person answers with `approval.respond`. */
  approvalId: Schema.optional(id),
  decision: Schema.optional(Schema.Literals(["approved", "declined"])),
  kind: Schema.Literal("approval_request"),
  summary: boundedText(MAX_SESSION_ITEM_FIELD_BYTES),
});
const errorItem = Schema.Struct({
  kind: Schema.Literal("error"),
  message: boundedText(1024, 1),
  retrying: Schema.optional(Schema.Boolean),
});
const usageItem = Schema.Struct({
  cachedInputTokens: tokenCount,
  inputTokens: tokenCount,
  kind: Schema.Literal("usage"),
  /** Model calls the runtime reported for the turn; absent when it reported none. */
  modelCallCount: Schema.optional(tokenCount),
  outputTokens: tokenCount,
  reasoningOutputTokens: tokenCount,
  totalTokens: tokenCount,
});

/** A path below the Session's worktree: `/`-separated, no empty, `.` or `..` segment. */
const worktreeRelativePath = (value: string): boolean =>
  !value.includes("\\") &&
  !value.includes("\0") &&
  value
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");

/** The file of the Session's worktree that holds a page, as the Node read it. */
const htmlFile = Schema.Struct({
  byteLength: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(MAX_SESSION_HTML_FILE_BYTES),
  ),
  /** Over the file's bytes: a new digest at the same path is a rewritten page. */
  digest: Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/u)),
  path: boundedText(MAX_SESSION_ITEM_PATH_BYTES, 1).check(
    Schema.makeFilter(worktreeRelativePath, {
      expected: "a relative path inside the Session's worktree",
    }),
  ),
});
/**
 * HTML an agent wrote: its text, the file that holds it, or both. The text
 * is the whole page, never a cut one, so a page over the text bound is a file
 * reference alone.
 */
const htmlItem = Schema.Struct({
  file: Schema.optional(htmlFile),
  html: Schema.optional(boundedText(MAX_SESSION_ITEM_HTML_BYTES)),
  kind: Schema.Literal("html"),
}).check(
  Schema.makeFilter(
    (item) => item.file !== undefined || item.html !== undefined,
    { expected: "HTML text, a file reference, or both" },
  ),
);

export const sessionItemEffectSchema = Schema.Union([
  messageItem,
  reasoningItem,
  toolCallItem,
  commandItem,
  fileChangeItem,
  approvalRequestItem,
  errorItem,
  usageItem,
  htmlItem,
]);

/** Harness-specific detail under one namespace; readers may ignore it. */
export const sessionItemExtensionEffectSchema = Schema.Struct({
  data: Schema.Unknown,
  namespace: id,
}).check(
  Schema.makeFilter(
    (extension) =>
      utf8Bytes(JSON.stringify(extension)) <= MAX_SESSION_ITEM_EXTENSION_BYTES,
    { expected: "an extension within its byte bound" },
  ),
);

const recordFields = {
  epoch: id,
  recordedAt: recordedAtEffectSchema,
  schemaVersion: Schema.Literal(SESSION_STREAM_SCHEMA_VERSION),
  sequence: sessionStreamSequenceEffectSchema,
  sessionId: id,
  turnId: id,
};

export const sessionTurnStatusEffectSchema = Schema.Literals([
  "completed",
  "failed",
  "interrupted",
]);
export const sessionItemStatusEffectSchema = Schema.Literals([
  "completed",
  "failed",
  "declined",
  "interrupted",
  "incomplete",
]);

const turnStartedRecord = Schema.Struct({
  ...recordFields,
  /** Set when a turn a Node stop cut starts again as itself: the transcript marks where it resumed. */
  resumed: Schema.optional(Schema.Literal("node_restart")),
  type: Schema.Literal("turn.started"),
});
const turnCompletedRecord = Schema.Struct({
  ...recordFields,
  /** Why a failed turn failed, when the runtime said. */
  failure: Schema.optional(failureDetailEffectSchema),
  status: sessionTurnStatusEffectSchema,
  type: Schema.Literal("turn.completed"),
});
const itemStartedRecord = Schema.Struct({
  ...recordFields,
  extension: Schema.optional(sessionItemExtensionEffectSchema),
  item: sessionItemEffectSchema,
  itemId: id,
  type: Schema.Literal("item.started"),
});
/** Text appended to an open item's message, summary or output; never durable. */
const itemDeltaRecord = Schema.Struct({
  ...recordFields,
  delta: boundedText(MAX_SESSION_ITEM_TEXT_BYTES, 1),
  itemId: id,
  type: Schema.Literal("item.delta"),
});
const itemCompletedRecord = Schema.Struct({
  ...recordFields,
  extension: Schema.optional(sessionItemExtensionEffectSchema),
  item: sessionItemEffectSchema,
  itemId: id,
  status: sessionItemStatusEffectSchema,
  type: Schema.Literal("item.completed"),
});

export const sessionStreamRecordEffectSchema = Schema.Union([
  turnStartedRecord,
  turnCompletedRecord,
  itemStartedRecord,
  itemDeltaRecord,
  itemCompletedRecord,
]);

export const sessionAttachSubscribeEffectSchema = Schema.Struct({
  authentication: nodeApiAuthenticationEffectSchema,
  kind: Schema.Literal("subscribe"),
  messageId: id,
  operationId: Schema.Literal("session.attach"),
  parameters: Schema.Struct({
    after: Schema.optional(
      Schema.Struct({ epoch: id, sequence: sessionStreamPositionEffectSchema }),
    ),
    sessionId: id,
  }),
  protocolVersion: protocolVersionEffectSchema,
  schemaVersion: Schema.Literal(NODE_API_SCHEMA_VERSION),
});

/** An item still open when the client synchronizes, with its text so far. */
export const sessionOpenItemEffectSchema = Schema.Struct({
  itemId: id,
  kind: Schema.Literals(SESSION_ITEM_KINDS),
  sequence: sessionStreamSequenceEffectSchema,
  text: boundedText(MAX_SESSION_ITEM_TEXT_BYTES),
  truncated,
  turnId: id,
});

const frameFields = {
  correlationId: id,
  operationId: Schema.Literal("session.attach"),
  protocolVersion: protocolVersionEffectSchema,
  schemaVersion: Schema.Literal(NODE_API_SCHEMA_VERSION),
  streamId: id,
};

const attachedFrame = Schema.Struct({
  ...frameFields,
  data: Schema.Struct({
    epoch: id,
    mode: Schema.Literals(["replay", "snapshot"]),
    sessionId: id,
  }),
  kind: Schema.Literal("attached"),
  terminal: Schema.Literal(false),
});
const recordsFrame = Schema.Struct({
  ...frameFields,
  data: Schema.Struct({
    records: Schema.Array(sessionStreamRecordEffectSchema).check(
      Schema.isBetweenLength(1, MAX_SESSION_ATTACH_BATCH_RECORDS),
    ),
  }),
  kind: Schema.Literal("records"),
  terminal: Schema.Literal(false),
});
const synchronizedFrame = Schema.Struct({
  ...frameFields,
  data: Schema.Struct({
    openItems: Schema.Array(sessionOpenItemEffectSchema).check(
      Schema.isMaxLength(MAX_SESSION_OPEN_ITEMS),
    ),
    sequence: sessionStreamPositionEffectSchema,
  }),
  kind: Schema.Literal("synchronized"),
  terminal: Schema.Literal(false),
});
const heartbeatFrame = Schema.Struct({
  ...frameFields,
  data: Schema.Struct({ sequence: sessionStreamPositionEffectSchema }),
  kind: Schema.Literal("heartbeat"),
  terminal: Schema.Literal(false),
});
const resyncFrame = Schema.Struct({
  ...frameFields,
  data: Schema.Struct({
    reason: Schema.Literals(["backpressure", "server_shutdown"]),
    recovery: Schema.Literal("reattach-after-cursor"),
  }),
  kind: Schema.Literal("resync"),
  terminal: Schema.Literal(true),
});
const errorFrame = Schema.Struct({
  ...frameFields,
  data: Schema.Struct({ error: protocolErrorEffectSchema }),
  kind: Schema.Literal("error"),
  terminal: Schema.Literal(true),
});

export const sessionAttachFrameEffectSchema = Schema.Union([
  attachedFrame,
  recordsFrame,
  synchronizedFrame,
  heartbeatFrame,
  resyncFrame,
  errorFrame,
]);
