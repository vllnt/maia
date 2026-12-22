import type { DatabaseSync } from "node:sqlite";

import { INBOX_AGGREGATE_TYPE, type InboxItem } from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  appendDerivedEvent,
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import {
  type Change,
  changeCommand,
  changedItem,
  type Commit,
  type InboxChange,
  inboxItemIdOf,
  type InboxListing,
  type InboxLookup,
  type InboxPosting,
  insertOf,
  itemOf,
  newestGoalDriftSchema,
  parsedResult,
  postedPayload,
  present,
  requireChangeable,
  SELECT,
  STATE_FILTERS,
} from "./store/index.js";
export { inboxItemIdOf, type InboxPosting } from "./store/index.js";
export { type InboxLookup } from "./store/index.js";
export { type InboxChange, type InboxListing } from "./store/index.js";

/** The one person a Node holds today: what waits for a person waits for them. */
export { INVOCATION_CONTEXT_ACTOR_LOCAL_USER as INBOX_PERSON_PRINCIPAL } from "@maiaos/protocol";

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
