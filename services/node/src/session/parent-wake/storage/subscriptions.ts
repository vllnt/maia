import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { sessionParentSql } from "../../storage/parent-link/index.js";

/** What a child does that its subscribers may wake on: a turn ended, a question, an approval. */
export type ChildWakeTopic = "approval" | "question" | "turn.settled";

/** The topics of the default subscription a parent that opted in holds on each child: every child event G3 wakes on. */
const DEFAULT_CHILD_TOPICS: readonly ChildWakeTopic[] = [
  "turn.settled",
  "question",
  "approval",
];

/** A child has one parent, so the child alone names its default subscription. */
const defaultSubscriptionId = (childSessionId: string): string =>
  `subscription_default_${childSessionId}`;

const parentRowSchema = Schema.Struct({ parentSessionId: Schema.String });
const decodeParentRow = Schema.decodeUnknownSync(parentRowSchema);

const PARENT_SQL = `SELECT parent.session_id AS parentSessionId FROM sessions
  JOIN sessions AS parent ON parent.session_id = ${sessionParentSql}
  WHERE sessions.session_id = ? AND parent.wake_on_child_settle = 1`;

/** The parent on this Node that opted in to the child's wakes, if any. */
const optedInParent = (
  database: DatabaseSync,
  childSessionId: string,
): string | undefined => {
  const row = database.prepare(PARENT_SQL).get(childSessionId);
  return row === undefined ? undefined : decodeParentRow(row).parentSessionId;
};

const INSERT_DEFAULT_SQL = `INSERT INTO subscriptions(subscription_id,
    revision, subscriber_session_id, target_type, target_id, topics_json,
    delivery, origin, state, created_at, updated_at)
  VALUES (?, 1, ?, 'session', ?, ?, 'wake', 'default', 'active', ?, ?)
  ON CONFLICT DO NOTHING`;

/**
 * Writes the default subscription a child owes its parent when that parent,
 * on this Node, opted in to its children's wakes; returns whether it has
 * one. Session create calls it in the transaction that links the child, so
 * the subscription exists from the child's first moment. Recording a child
 * event calls it too, so a child linked by any other path keeps G3's rule:
 * an opted-in parent wakes on every child. A child on another Node names
 * its parent here, which opted in when it watched the child. A second call
 * changes nothing, and never revives a subscription that ended.
 */
export const ensureDefaultSubscription = (
  database: DatabaseSync,
  input: {
    readonly childSessionId: string;
    readonly parentSessionId?: string;
    readonly recordedAt: string;
  },
): boolean => {
  const parentSessionId =
    input.parentSessionId ?? optedInParent(database, input.childSessionId);
  if (parentSessionId === undefined) return false;
  database
    .prepare(INSERT_DEFAULT_SQL)
    .run(
      defaultSubscriptionId(input.childSessionId),
      parentSessionId,
      input.childSessionId,
      JSON.stringify(DEFAULT_CHILD_TOPICS),
      input.recordedAt,
      input.recordedAt,
    );
  return true;
};

const subscriptionRowSchema = Schema.Struct({
  subscriberSessionId: Schema.String,
  subscriptionId: Schema.String,
});
const decodeSubscriptionRow = Schema.decodeUnknownSync(subscriptionRowSchema);

/** One active subscription that wakes its subscriber on a child's event. */
export type ChildSubscription = typeof subscriptionRowSchema.Type;

/** The active wake subscriptions on a child Session that name `topic`, oldest first. */
export const activeChildSubscriptions = (
  database: DatabaseSync,
  input: { readonly childSessionId: string; readonly topic: ChildWakeTopic },
): readonly ChildSubscription[] =>
  database
    .prepare(
      `SELECT subscription_id AS subscriptionId,
        subscriber_session_id AS subscriberSessionId
      FROM subscriptions
      WHERE target_type = 'session' AND target_id = ? AND state = 'active'
        AND delivery = 'wake'
        AND EXISTS (SELECT 1 FROM json_each(topics_json) WHERE value = ?)
      ORDER BY rowid`,
    )
    .all(input.childSessionId, input.topic)
    .map((row) => decodeSubscriptionRow(row));
