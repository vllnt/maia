import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  INBOX_AGGREGATE_TYPE,
  INBOX_SCHEMA_VERSION,
  type InboxItem,
  inboxItemSchema,
  type InboxListParameters,
  type InboxSettleParameters,
  type InboxSnoozeParameters,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  appendDerivedEvent,
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

/** The one person a Node holds today: what waits for a person waits for them. */
export { INVOCATION_CONTEXT_ACTOR_LOCAL_USER as INBOX_PERSON_PRINCIPAL } from "@maiaos/protocol";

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

const hash = (value: unknown): string =>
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

const SELECT = `SELECT i.item_id AS itemId, i.principal_id AS principalId,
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
const present = (
  fields: Readonly<Record<string, null | string | undefined>>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(fields).filter(
      (entry): entry is [string, string] =>
        entry[1] !== null && entry[1] !== undefined,
    ),
  );

/** The item a row stores; a snooze that has run out reads `open` again. */
const itemOf = (raw: unknown, now: string): InboxItem => {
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

/** An empty text binds as the column's NULL. */
const INSERT_ITEM = `INSERT OR IGNORE INTO inbox_items(
    item_id, principal_id, kind, state, approval_id, session_id, turn_id,
    secret_name, created_at, updated_at
  ) VALUES (?, ?, ?, 'open', NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), ?, ?)`;

/**
 * A must-read item's statement: it alone names the title and text
 * columns (v138), so the other kinds' inserts keep to the columns they need.
 */
const INSERT_MUST_READ = `INSERT OR IGNORE INTO inbox_items(
    item_id, principal_id, kind, state, session_id, title, markdown,
    created_at, updated_at
  ) VALUES (?, ?, 'must_read', 'open', ?, ?, ?, ?, ?)`;

/** The event of a new item: the IDs of its source, no title and no text. */
const postedPayload = ({
  approvalId,
  kind,
  principalId,
  proposedBy,
  secretName,
  sessionId,
  turnId,
}: InboxPosting): string =>
  JSON.stringify(
    present({
      approvalId,
      kind,
      principalId,
      proposedBy,
      secretName,
      sessionId,
      turnId,
    }),
  );

/** The statement and values that store `posting`, without its ID and times. */
const insertOf = ({
  approvalId,
  kind,
  markdown,
  principalId,
  secretName,
  sessionId,
  title,
  turnId,
}: InboxPosting): readonly [string, readonly string[]] =>
  kind === "must_read"
    ? [
        INSERT_MUST_READ,
        [principalId, sessionId ?? "", title ?? "", markdown ?? ""],
      ]
    : [
        INSERT_ITEM,
        [
          principalId,
          kind,
          approvalId ?? "",
          sessionId ?? "",
          turnId ?? "",
          secretName ?? "",
        ],
      ];

/** Adds an item for a source that has none; a source that already has one adds nothing. */
export const postInboxItem = (
  database: DatabaseSync,
  posting: InboxPosting,
  now: string,
): void => {
  const itemId = inboxItemIdOf(posting);
  const [statement, values] = insertOf(posting);
  const { changes } = database
    .prepare(statement)
    .run(itemId, ...values, now, now);
  if (changes === 0) return;
  appendDerivedEvent(database, {
    aggregateId: itemId,
    aggregateType: INBOX_AGGREGATE_TYPE,
    kind: "inbox.posted",
    payloadJson: postedPayload(posting),
    recordedAt: now,
  });
};

/** Secret requests a Session holds that no one has settled yet. */
export const countOpenSecretRequests = (
  database: DatabaseSync,
  sessionId: string,
): number =>
  Schema.decodeUnknownSync(Schema.Struct({ open: Schema.Number }))(
    database
      .prepare(
        "SELECT count(*) AS open FROM inbox_items WHERE kind = 'secret_request' AND state <> 'settled' AND session_id = ?",
      )
      .get(sessionId),
  ).open;

/** Must-read texts a Session posted that its person has not read yet. */
export const countUnreadMustRead = (
  database: DatabaseSync,
  sessionId: string,
): number =>
  Schema.decodeUnknownSync(Schema.Struct({ open: Schema.Number }))(
    database
      .prepare(
        "SELECT count(*) AS open FROM inbox_items WHERE kind = 'must_read' AND state <> 'settled' AND session_id = ?",
      )
      .get(sessionId),
  ).open;

/** The text a `must_read` item holds; `inbox.show` alone reads it. */
export const readInboxMarkdown = (
  database: DatabaseSync,
  itemId: string,
): string => {
  const row = database
    .prepare(
      "SELECT markdown FROM inbox_items WHERE item_id = ? AND kind = 'must_read'",
    )
    .get(itemId);
  const markdown = row?.markdown;
  if (typeof markdown !== "string")
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The stored must-read item has no text.",
    );
  return markdown;
};

/**
 * Settles every unsettled request for a secret once it holds a value, whoever
 * asked and whoever set it. The card carries the name and no text, so
 * settling it reveals nothing more.
 */
export const settleInboxItemsOfSecret = (
  database: DatabaseSync,
  secretName: string,
  now: string,
): void => {
  database
    .prepare(
      "SELECT item_id AS itemId FROM inbox_items WHERE kind = 'secret_request' AND state <> 'settled' AND secret_name = ?",
    )
    .all(secretName)
    .forEach((row) => {
      const itemId = String(row.itemId);
      database
        .prepare(
          "UPDATE inbox_items SET state = 'settled', snoozed_until = NULL, updated_at = ? WHERE item_id = ?",
        )
        .run(now, itemId);
      appendDerivedEvent(database, {
        aggregateId: itemId,
        aggregateType: INBOX_AGGREGATE_TYPE,
        kind: "inbox.settled",
        payloadJson: JSON.stringify({ by: "secret", secretName }),
        recordedAt: now,
      });
    });
};

const newestGoalDriftSchema = Schema.Struct({
  state: Schema.String,
  updatedAt: Schema.String,
});

/**
 * A Session's `goal_drift` item that still waits, or else the one settled
 * last: its state and the time of its last change. A state raised after that
 * time has had no item yet.
 */
export const readNewestGoalDriftItem = (
  database: DatabaseSync,
  sessionId: string,
): typeof newestGoalDriftSchema.Type | undefined => {
  const row = database
    .prepare(
      `SELECT state, updated_at AS updatedAt FROM inbox_items
       WHERE kind = 'goal_drift' AND session_id = ?
       ORDER BY state = 'settled', updated_at DESC LIMIT 1`,
    )
    .get(sessionId);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(newestGoalDriftSchema)(row);
};

/** Settles a Session's `goal_drift` item once its work is back on goal; a settled item stays settled. */
export const settleGoalDriftItem = (
  database: DatabaseSync,
  sessionId: string,
  now: string,
): void => {
  const row = database
    .prepare(
      "SELECT item_id AS itemId FROM inbox_items WHERE kind = 'goal_drift' AND state <> 'settled' AND session_id = ?",
    )
    .get(sessionId);
  if (row === undefined) return;
  const itemId = String(row.itemId);
  database
    .prepare(
      "UPDATE inbox_items SET state = 'settled', snoozed_until = NULL, updated_at = ? WHERE item_id = ?",
    )
    .run(now, itemId);
  appendDerivedEvent(database, {
    aggregateId: itemId,
    aggregateType: INBOX_AGGREGATE_TYPE,
    kind: "inbox.settled",
    payloadJson: JSON.stringify({ by: "drift", sessionId }),
    recordedAt: now,
  });
};

/**
 * Settles the item of a request that left `pending`, whoever resolved it: the
 * person, a coordinator, the expiry or a stop. A settled item stays settled.
 */
export const settleInboxItemOfApproval = (
  database: DatabaseSync,
  approvalId: string,
  now: string,
): void => {
  const row = database
    .prepare(
      "SELECT item_id AS itemId FROM inbox_items WHERE approval_id = ? AND state != 'settled'",
    )
    .get(approvalId);
  if (row === undefined) return;
  const itemId = String(row.itemId);
  database
    .prepare(
      "UPDATE inbox_items SET state = 'settled', snoozed_until = NULL, updated_at = ? WHERE item_id = ?",
    )
    .run(now, itemId);
  appendDerivedEvent(database, {
    aggregateId: itemId,
    aggregateType: INBOX_AGGREGATE_TYPE,
    kind: "inbox.settled",
    payloadJson: JSON.stringify({ approvalId, by: "resolution" }),
    recordedAt: now,
  });
};

export const readInboxItem = (
  database: DatabaseSync,
  itemId: string,
  now: string,
): InboxItem | undefined => {
  const row = database.prepare(`${SELECT} WHERE i.item_id = ?`).get(itemId);
  return row === undefined ? undefined : itemOf(row, now);
};

/** One principal's ask for one item, at the time of the ask. */
export type InboxLookup = {
  readonly itemId: string;
  readonly now: string;
  readonly principalId: string;
};

/** An item of this principal, or the refusal that reads the same for an unknown item and another principal's. */
export const requireInboxItem = (
  database: DatabaseSync,
  { itemId, now, principalId }: InboxLookup,
): InboxItem => {
  const item = readInboxItem(database, itemId, now);
  if (item?.principalId !== principalId)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The inbox item was not found.",
    );
  return item;
};

/** The rows each state selects; a snooze that has run out counts as `open`. */
const STATE_FILTERS = {
  open: {
    sql: "(i.state = 'open' OR (i.state = 'snoozed' AND i.snoozed_until <= ?))",
    timed: true,
  },
  settled: { sql: "i.state = 'settled'", timed: false },
  snoozed: {
    sql: "(i.state = 'snoozed' AND i.snoozed_until > ?)",
    timed: true,
  },
} as const;

/** One principal's ask for a page of their items, at the time of the ask. */
export type InboxListing = {
  readonly now: string;
  readonly parameters: InboxListParameters;
  readonly principalId: string;
};

/** Newest first; the principal's own items in one state, `open` unless asked. */
export const listInboxItems = (
  database: DatabaseSync,
  { now, parameters, principalId }: InboxListing,
): readonly InboxItem[] => {
  const filter = STATE_FILTERS[parameters.state ?? "open"];
  return database
    .prepare(
      `${SELECT} WHERE i.principal_id = ? AND ${filter.sql}
       ORDER BY i.created_at DESC, i.item_id DESC LIMIT ?`,
    )
    .all(principalId, ...(filter.timed ? [now] : []), parameters.limit)
    .map((row) => itemOf(row, now));
};

type Change = {
  readonly actorId: string;
  readonly now: string;
  readonly parameters: InboxSettleParameters | InboxSnoozeParameters;
};

const isSnooze = (
  parameters: Change["parameters"],
): parameters is InboxSnoozeParameters => "until" in parameters;

/** What a change would leave: the item at the next revision. */
const changedItem = (
  current: InboxItem,
  { now, parameters }: Change,
): InboxItem => {
  const { snoozedUntil: _until, ...rest } = current;
  return inboxItemSchema.parse({
    ...rest,
    revision: String(BigInt(current.revision) + 1n),
    ...(isSnooze(parameters)
      ? { snoozedUntil: parameters.until, state: "snoozed" }
      : { state: "settled" }),
    updatedAt: now,
  });
};

/** An item still to change, as the person read it, in a state the change allows. */
const requireChangeable = (
  current: InboxItem,
  { now, parameters }: Change,
): void => {
  if (current.state === "settled")
    throw makeNodeRuntimeError(
      "approval_closed",
      "The inbox item is already settled.",
    );
  if (current.revision !== parameters.expectedRevision)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The inbox item changed since you read it; show it again.",
      true,
    );
  if (isSnooze(parameters) && parameters.until <= now)
    throw makeNodeRuntimeError(
      "frame_invalid",
      "Snooze until a time that has not passed.",
    );
  if (
    !isSnooze(parameters) &&
    (current.approvalId !== undefined || current.kind === "confirmation")
  )
    throw makeNodeRuntimeError(
      "frame_invalid",
      "A request settles when it is answered: answer it, or snooze it.",
    );
};

export type InboxChange = {
  readonly item: InboxItem;
  readonly persisted: PersistedCommandResult;
};

const changeCommand = ({ actorId, parameters }: Change) => ({
  actorId,
  commandId: parameters.commandId,
  method: isSnooze(parameters) ? "inbox.snooze" : "inbox.settle",
  requestDigest: hash([
    parameters.itemId,
    parameters.expectedRevision,
    isSnooze(parameters) ? parameters.until : undefined,
  ]),
});

const storedJson = Schema.fromJsonString(Schema.Unknown);

const parsedResult = (persisted: PersistedCommandResult): InboxItem => {
  try {
    return inboxItemSchema.parse(
      Schema.decodeUnknownSync(storedJson)(persisted.resultJson),
    );
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The stored inbox receipt is invalid.",
    );
  }
};

type Commit = {
  readonly command: ReturnType<typeof changeCommand>;
  readonly current: InboxItem;
  readonly item: InboxItem;
  readonly now: string;
};

/** Writes the item at its next revision with the command's receipt, in one commit. */
const commitChange = (
  database: DatabaseSync,
  { command, current, item, now }: Commit,
): PersistedCommandResult =>
  commitCommandWithMutation({
    database,
    input: {
      ...command,
      aggregateId: item.itemId,
      aggregateType: INBOX_AGGREGATE_TYPE,
      eventPayloadJson: JSON.stringify({
        by: "principal",
        ...present({ snoozedUntil: item.snoozedUntil }),
      }),
      eventType: item.state === "settled" ? "inbox.settled" : "inbox.snoozed",
      expectedRevision: BigInt(current.revision),
      resultJson: JSON.stringify(item),
      targetId: item.itemId,
      targetType: INBOX_AGGREGATE_TYPE,
    },
    mutate: () => {
      database
        .prepare(
          "UPDATE inbox_items SET state = ?, snoozed_until = NULLIF(?, ''), updated_at = ? WHERE item_id = ?",
        )
        .run(item.state, item.snoozedUntil ?? "", now, item.itemId);
    },
    recordedAt: now,
  });

/**
 * Settles or snoozes one of the principal's items at the revision they read,
 * with a receipt. It checks ownership first, so a refusal reveals nothing. A
 * retry with the same command ID replays its receipt and the item as that
 * receipt recorded it. Any other change to a settled item gets a refusal.
 */
export const changeInboxItem = (
  database: DatabaseSync,
  change: Change,
): InboxChange => {
  const { actorId, now, parameters } = change;
  const current = requireInboxItem(database, {
    itemId: parameters.itemId,
    now,
    principalId: actorId,
  });
  const command = changeCommand(change);
  const replayed = findPersistedCommand(database, command);
  if (replayed !== undefined)
    return { item: parsedResult(replayed), persisted: replayed };
  requireChangeable(current, change);
  const item = changedItem(current, change);
  return {
    item,
    persisted: commitChange(database, { command, current, item, now }),
  };
};
