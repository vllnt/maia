import { createHash } from "node:crypto";

import {
  INBOX_AGGREGATE_TYPE,
  INBOX_SCHEMA_VERSION,
  type InboxItem,
  inboxItemSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

/**
 * What waits for a principal, named by the IDs of its source. A secret request
 * names the secret and the command that asked, and never a value.
 */
export type InboxPosting = {
  readonly approvalId?: string;
  /** What makes a bot's proposal one item: the bot's command ID, or the digest of its input (B4). */
  readonly confirmationKey?: string;
  readonly kind: InboxItem["kind"];
  /** A `must_read` item's text, which `inbox.show` alone reads back. */
  readonly markdown?: string;
  /** When the Node raised a `goal_drift` item's drift: a later drift makes a new item. */
  readonly openedAt?: string;
  readonly principalId: string;
  /** The bot whose proposal a `confirmation` item holds. */
  readonly proposedBy?: string;
  readonly requestId?: string;
  readonly secretName?: string;
  readonly sessionId?: string;
  /** A `must_read` item's one-line title. */
  readonly title?: string;
  readonly turnId?: string;
};

export const hash = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * One source makes one item, so a retried post finds the item it made. A
 * secret request and a must-read text have the command that posted them for
 * their source; the other kinds keep the sources they had.
 */
const sourceOf = ({
  approvalId,
  confirmationKey,
  kind,
  openedAt,
  principalId,
  proposedBy,
  requestId,
  secretName,
  sessionId,
  turnId,
}: InboxPosting): readonly unknown[] => {
  if (kind === "goal_drift") return [kind, principalId, sessionId, openedAt];
  if (kind === "must_read") return [kind, principalId, sessionId, requestId];
  if (confirmationKey !== undefined)
    return [kind, principalId, proposedBy, confirmationKey];
  return secretName === undefined
    ? [kind, principalId, approvalId, sessionId, turnId]
    : [kind, principalId, sessionId, secretName, requestId];
};

export const inboxItemIdOf = (posting: InboxPosting): string =>
  `inbox_${hash(sourceOf(posting)).slice(0, 32)}`;

const rowSchema = Schema.Struct({
  approvalId: Schema.NullOr(Schema.String),
  botName: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  itemId: Schema.String,
  kind: Schema.String,
  principalId: Schema.String,
  revision: Schema.String,
  secretName: Schema.NullOr(Schema.String),
  sessionId: Schema.NullOr(Schema.String),
  snoozedUntil: Schema.NullOr(Schema.String),
  state: Schema.String,
  title: Schema.NullOr(Schema.String),
  turnId: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});

const decodeRow = Schema.decodeUnknownSync(rowSchema);

export const SELECT = `SELECT i.item_id AS itemId, i.principal_id AS principalId,
    i.kind AS kind, i.state AS state, i.approval_id AS approvalId,
    i.secret_name AS secretName, i.session_id AS sessionId, i.turn_id AS turnId,
    i.snoozed_until AS snoozedUntil, i.title AS title, i.created_at AS createdAt,
    i.updated_at AS updatedAt, CAST(r.revision AS TEXT) AS revision,
    p.name AS botName
  FROM inbox_items i
  JOIN aggregate_revisions r
    ON r.aggregate_type = '${INBOX_AGGREGATE_TYPE}' AND r.aggregate_id = i.item_id
  LEFT JOIN inbox_confirmations c ON c.item_id = i.item_id
  LEFT JOIN node_principals p ON p.principal_id = c.bot_principal_id`;

/** The fields a value holds, without the ones it leaves empty. */
export const present = (
  fields: Readonly<Record<string, null | string | undefined>>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(fields).filter(
      (entry): entry is [string, string] =>
        entry[1] !== null && entry[1] !== undefined,
    ),
  );

/** The item a row stores; a snooze that has run out reads `open` again. */
export const itemOf = (raw: unknown, now: string): InboxItem => {
  try {
    const row = decodeRow(raw);
    const woke = row.state === "snoozed" && (row.snoozedUntil ?? "") <= now;
    return inboxItemSchema.parse({
      ...present({
        approvalId: row.approvalId,
        botName: row.botName,
        secretName: row.secretName,
        sessionId: row.sessionId,
        snoozedUntil: woke ? undefined : row.snoozedUntil,
        title: row.title,
        turnId: row.turnId,
      }),
      createdAt: row.createdAt,
      itemId: row.itemId,
      kind: row.kind,
      principalId: row.principalId,
      revision: row.revision,
      schemaVersion: INBOX_SCHEMA_VERSION,
      state: woke ? "open" : row.state,
      updatedAt: row.updatedAt,
    });
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The stored inbox item is invalid.",
    );
  }
};
