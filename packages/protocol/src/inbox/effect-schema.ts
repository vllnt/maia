import * as Schema from "effect/Schema";

import {
  approvalDecisionConsistentEffectFilter,
  approvalDecisionFieldsEffectSchema,
  approvalEffectSchema,
} from "../approval/effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema as revision,
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema as at,
} from "../envelope/effect-schema.js";
import { secretNameEffectSchema } from "../secret/effect-schema.js";

export const INBOX_SCHEMA_VERSION = "maia.inbox/v1";
export const INBOX_AGGREGATE_TYPE = "inbox_item";
export const MAX_INBOX_PAGE_SIZE = 50;
/** A must-read item's title: one line, what a list shows of it. */
export const MAX_INBOX_TITLE_LENGTH = 120;
/** A must-read item's Markdown, in UTF-8 bytes. */
export const MAX_INBOX_MARKDOWN_BYTES = 64 * 1024;

export const inboxItemIdEffectSchema = id.check(
  Schema.isPattern(/^inbox_[a-f0-9]{32}$/u),
);
/**
 * What waits for a person; `confirmation` items come from bot confirmation
 * routing (B4), `secret_request` is a secret a Session asks for by name,
 * `goal_drift` is a goal holder whose work stalled or drifted (D-353), and
 * `must_read` is a text a Session posts for its person to read (MUSTREAD-1).
 */
export const inboxKindEffectSchema = Schema.Literals([
  "approval",
  "confirmation",
  "failed_turn",
  "finished_session",
  "goal_drift",
  "must_read",
  "question",
  "secret_request",
]);
const stateEffectSchema = Schema.Literals(["open", "settled", "snoozed"]);

/** How long a bot's proposal waits for its person; after that no one can confirm it (B4). */
export const BOT_CONFIRMATION_TTL_MILLISECONDS = 24 * 60 * 60 * 1000;
export const MAX_BOT_CONFIRMATION_TARGETS = 16;

const hexDigest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const requestDigest = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
);
/** One thing a proposal names by ID: `sessionId` in the input reads `{ type: "session", id }`. */
const targetEffectSchema = Schema.Struct({
  id,
  type: Schema.String.check(Schema.isPattern(/^[a-z][a-z_]{0,31}$/u)),
});

/** What a person reads of a bot's proposal, and the bot reads back (B4). */
export const inboxConfirmationPreviewFields = {
  expiresAt: at,
  input: Schema.Record(Schema.String, Schema.Unknown),
  inputDigest: hexDigest,
  requestDigest,
  revision: Schema.optional(revision),
  targets: Schema.Array(targetEffectSchema).check(
    Schema.isMaxLength(MAX_BOT_CONFIRMATION_TARGETS),
  ),
};
/** A bot's name: lowercase letters, digits and hyphens, starting with a letter. */
export const botNameEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/u),
);
export const botProposalOperationEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 128),
);

/**
 * What a bot proposes and its person decides (B4, D-180): the exact operation
 * and input, the input's digest, the bot that asked (`principalId`, with
 * its name while the Node still knows the bot), the revision and targets the
 * input names, and the expiry. `requestDigest` binds
 * them all; a person repeats it to confirm, so a confirmation fits this
 * proposal alone. A pending proposal past `expiresAt` reads `expired`. The
 * resolution names the person who decided, never the bot, and the reason
 * they gave for a denial.
 */
export const inboxConfirmationEffectSchema = Schema.Struct({
  ...inboxConfirmationPreviewFields,
  createdAt: at,
  itemId: inboxItemIdEffectSchema,
  operation: botProposalOperationEffectSchema,
  principalId: id,
  principalName: Schema.optional(botNameEffectSchema),
  resolution: Schema.optional(
    Schema.Struct({
      actorId: id,
      /** The receipt of the operation that ran, for a confirmed proposal. */
      executedReceiptId: Schema.optional(id),
      /** Why the person denied it, when they said; the bot reads it on its receipt. */
      reason: approvalDecisionFieldsEffectSchema.reason,
      resolvedAt: at,
    }),
  ),
  status: Schema.Literals(["confirmed", "denied", "expired", "pending"]),
}).check(
  Schema.makeFilter(
    (value) =>
      Date.parse(value.expiresAt) > Date.parse(value.createdAt) &&
      (value.status === "confirmed" || value.status === "denied") ===
        (value.resolution !== undefined) &&
      value.resolution?.actorId !== value.principalId &&
      (value.resolution?.executedReceiptId === undefined ||
        value.status === "confirmed") &&
      (value.resolution?.reason === undefined || value.status === "denied"),
    {
      expected:
        "a proposal with a later expiry, resolved by a person other than the bot exactly when confirmed or denied, with a reason for a denial alone",
    },
  ),
);

const utf8 = new TextEncoder();

/** One line of text: no control character, no bidirectional override, not blank. */
export const inboxTitleEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_INBOX_TITLE_LENGTH),
  Schema.isPattern(/^[^\p{Cc}\u202A-\u202E\u2066-\u2069]*$/u),
  Schema.isPattern(/\S/u),
);

/** A control character or bidirectional override. */
const UNPRINTABLE = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u;

/**
 * Whether `value` holds no unprintable character besides its tabs and line
 * feeds. Two single-class scans, so the check takes linear
 * time on any input (no alternation inside a repeat to backtrack through).
 */
const holdsNoControlButTabsAndLines = (value: string): boolean =>
  !UNPRINTABLE.test(value.replaceAll(/[\t\n]/gu, ""));

/**
 * A must-read text: Markdown a client renders as text, never as HTML. It
 * holds line breaks and tabs, and no other control character, such as a
 * terminal escape, and no bidirectional override, so a terminal prints what
 * the Session wrote.
 */
export const inboxMarkdownEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_INBOX_MARKDOWN_BYTES),
  Schema.makeFilter(holdsNoControlButTabsAndLines, {
    expected:
      "Markdown with no control character but tabs and line breaks, and no bidirectional override",
  }),
  Schema.isPattern(/\S/u),
  Schema.makeFilter(
    (value) => utf8.encode(value).byteLength <= MAX_INBOX_MARKDOWN_BYTES,
    {
      expected: `Markdown of at most ${String(MAX_INBOX_MARKDOWN_BYTES)} UTF-8 bytes`,
    },
  ),
);

/** The kinds that name the Session they are about. */
const SESSION_KINDS = new Set([
  "failed_turn",
  "finished_session",
  "goal_drift",
  "must_read",
]);

const isPrompt = (kind: string): boolean =>
  kind === "approval" || kind === "question";

/**
 * One thing that waits for one person. It names its source by ID and carries
 * no text: `inbox.show` returns the request a person reads. `snoozed` holds
 * until `snoozedUntil`, then the item reads `open` again. A `secret_request`
 * item names the secret and the Session that asks, and nothing else: a person
 * answers it by setting the value in the secret store, never in the inbox. A
 * `must_read` item names its Session and carries its one-line `title`; a
 * person reads its Markdown with `inbox.show` and settles it once read.
 */
export const inboxItemEffectSchema = Schema.Struct({
  approvalId: Schema.optional(id),
  /** The name of the bot whose proposal a `confirmation` item holds, while the Node still knows the bot. */
  botName: Schema.optional(botNameEffectSchema),
  createdAt: at,
  itemId: inboxItemIdEffectSchema,
  kind: inboxKindEffectSchema,
  principalId: id,
  revision,
  schemaVersion: Schema.Literal(INBOX_SCHEMA_VERSION),
  secretName: Schema.optional(secretNameEffectSchema),
  sessionId: Schema.optional(id),
  snoozedUntil: Schema.optional(at),
  state: stateEffectSchema,
  title: Schema.optional(inboxTitleEffectSchema),
  turnId: Schema.optional(id),
  updatedAt: at,
}).check(
  Schema.makeFilter(
    (value) =>
      (value.state === "snoozed") === (value.snoozedUntil !== undefined) &&
      (isPrompt(value.kind)
        ? value.approvalId !== undefined &&
          value.sessionId !== undefined &&
          value.turnId !== undefined
        : value.approvalId === undefined) &&
      (SESSION_KINDS.has(value.kind) ? value.sessionId !== undefined : true) &&
      (value.kind === "secret_request"
        ? value.secretName !== undefined && value.sessionId !== undefined
        : value.secretName === undefined) &&
      (value.kind === "must_read") === (value.title !== undefined) &&
      (value.botName === undefined || value.kind === "confirmation") &&
      Date.parse(value.createdAt) <= Date.parse(value.updatedAt),
    { expected: "a consistent inbox item" },
  ),
);

export const inboxListParametersEffectSchema = Schema.Struct({
  limit: Schema.Int.check(
    Schema.isBetween({ maximum: MAX_INBOX_PAGE_SIZE, minimum: 1 }),
  ),
  /** `open` (the default) is what waits now; `snoozed` and `settled` list the others. */
  state: Schema.optional(stateEffectSchema),
});
export const inboxShowParametersEffectSchema = Schema.Struct({
  itemId: inboxItemIdEffectSchema,
});
/** An answer to the request an item holds: the approval decision, bound to the digest read. */
export const inboxRespondParametersEffectSchema = Schema.Struct({
  itemId: inboxItemIdEffectSchema,
  ...approvalDecisionFieldsEffectSchema,
}).check(approvalDecisionConsistentEffectFilter);
const change = {
  commandId: id,
  expectedRevision: revision,
  itemId: inboxItemIdEffectSchema,
};
export const inboxSettleParametersEffectSchema = Schema.Struct(change);
export const inboxSnoozeParametersEffectSchema = Schema.Struct({
  ...change,
  until: at,
});

export const inboxListResultEffectSchema = Schema.Struct({
  items: Schema.Array(inboxItemEffectSchema).check(
    Schema.isMaxLength(MAX_INBOX_PAGE_SIZE),
  ),
  method: Schema.Literal("inbox.list"),
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.items.map((item) => item.itemId)).size ===
      value.items.length,
    { expected: "unique inbox items" },
  ),
);
/**
 * `approval` is the request a person reads, present for an approval or a
 * question; `confirmation` is the bot's proposal a `confirmation` item holds;
 * `markdown` is the text a `must_read` item holds.
 */
export const inboxShowResultEffectSchema = Schema.Struct({
  approval: Schema.optional(approvalEffectSchema),
  confirmation: Schema.optional(inboxConfirmationEffectSchema),
  item: inboxItemEffectSchema,
  markdown: Schema.optional(inboxMarkdownEffectSchema),
  method: Schema.Literal("inbox.show"),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.approval === undefined) ===
        (value.item.approvalId === undefined) &&
      value.approval?.approvalId === value.item.approvalId &&
      (value.confirmation === undefined) ===
        (value.item.kind !== "confirmation") &&
      (value.confirmation === undefined ||
        value.confirmation.itemId === value.item.itemId) &&
      (value.markdown === undefined) === (value.item.kind !== "must_read"),
    { expected: "the approval, the proposal or the text the item names" },
  ),
);

const confirmed = {
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  item: inboxItemEffectSchema,
  receipt: commandReceiptEffectSchema,
};
const receiptMatches = (
  value: {
    readonly commandId: string;
    readonly item: typeof inboxItemEffectSchema.Type;
    readonly method: string;
    readonly receipt: typeof commandReceiptEffectSchema.Type;
  },
  target: { readonly id: string; readonly type: string },
): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === target.type &&
  value.receipt.target.id === target.id;

/** One receipt names the answer: it targets the approval the item holds, and the item settled with it. */
const inboxApprovalAnsweredEffectSchema = Schema.Struct({
  ...confirmed,
  approval: approvalEffectSchema,
  method: Schema.Literal("inbox.respond"),
}).check(
  Schema.makeFilter(
    (value) =>
      value.approval.status !== "pending" &&
      value.item.state === "settled" &&
      value.item.approvalId === value.approval.approvalId &&
      value.approval.resolution?.actorId === value.receipt.actorId &&
      value.receipt.aggregateRevision === value.approval.revision &&
      receiptMatches(value, {
        id: value.approval.approvalId,
        type: "approval",
      }),
    { expected: "a resolved approval bound to its receipt" },
  ),
);
/**
 * A person's decision on a bot's proposal. The receipt targets the item and
 * names the person; the proposal it settles names the bot. A confirmed
 * proposal carries the receipt of the operation that ran, when it has one.
 */
const inboxConfirmationDecidedEffectSchema = Schema.Struct({
  ...confirmed,
  confirmation: inboxConfirmationEffectSchema,
  executed: Schema.optional(commandReceiptEffectSchema),
  method: Schema.Literal("inbox.respond"),
}).check(
  Schema.makeFilter(
    (value) =>
      value.item.state === "settled" &&
      value.confirmation.itemId === value.item.itemId &&
      value.confirmation.resolution?.actorId === value.receipt.actorId &&
      value.receipt.actorId !== value.confirmation.principalId &&
      value.executed?.receiptId ===
        value.confirmation.resolution?.executedReceiptId &&
      receiptMatches(value, {
        id: value.item.itemId,
        type: INBOX_AGGREGATE_TYPE,
      }),
    { expected: "a decided proposal bound to the person's receipt" },
  ),
);
export const inboxRespondResultEffectSchema = Schema.Union([
  inboxApprovalAnsweredEffectSchema,
  inboxConfirmationDecidedEffectSchema,
]);
const changedItemFilter = Schema.makeFilter(
  (value: {
    readonly commandId: string;
    readonly item: typeof inboxItemEffectSchema.Type;
    readonly method: string;
    readonly receipt: typeof commandReceiptEffectSchema.Type;
  }) =>
    receiptMatches(value, {
      id: value.item.itemId,
      type: INBOX_AGGREGATE_TYPE,
    }),
  { expected: "an inbox item bound to its receipt" },
);
export const inboxSettleResultEffectSchema = Schema.Struct({
  ...confirmed,
  method: Schema.Literal("inbox.settle"),
}).check(changedItemFilter);
export const inboxSnoozeResultEffectSchema = Schema.Struct({
  ...confirmed,
  method: Schema.Literal("inbox.snooze"),
}).check(changedItemFilter);

/**
 * A text a Session posts for its person to read (MUSTREAD-1): a draft, a
 * report, what a question refers to. The command ID makes one item; a retry
 * with it returns that item.
 */
export const inboxPostParametersEffectSchema = Schema.Struct({
  commandId: id,
  markdown: inboxMarkdownEffectSchema,
  title: inboxTitleEffectSchema,
});
/**
 * `inbox.must-read.posted`: a Session posted a must-read item. The payload
 * names the item and the Session, never the title or the text.
 */
export const inboxMustReadPostedEffectSchema = Schema.Struct({
  itemId: inboxItemIdEffectSchema,
  sessionId: id,
});
/** The posted item, unread (`open`), bound to its receipt. */
export const inboxPostResultEffectSchema = Schema.Struct({
  ...confirmed,
  method: Schema.Literal("inbox.post"),
}).check(
  changedItemFilter,
  Schema.makeFilter((value) => value.item.kind === "must_read", {
    expected: "a must-read item",
  }),
);

export const inboxRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("inbox.list"),
    parameters: inboxListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("inbox.post"),
    parameters: inboxPostParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("inbox.respond"),
    parameters: inboxRespondParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("inbox.settle"),
    parameters: inboxSettleParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("inbox.show"),
    parameters: inboxShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("inbox.snooze"),
    parameters: inboxSnoozeParametersEffectSchema,
  }),
]);
export const inboxResultEffectSchema = Schema.Union([
  inboxListResultEffectSchema,
  inboxPostResultEffectSchema,
  inboxRespondResultEffectSchema,
  inboxSettleResultEffectSchema,
  inboxShowResultEffectSchema,
  inboxSnoozeResultEffectSchema,
]);
