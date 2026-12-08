import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { sessionParentSql } from "../../storage/parent-link/index.js";

/** What a child does that its parent may wake on: a turn ended, a question, an approval. */
export type ChildWakeTopic = "approval" | "question" | "turn.settled";

/** The topics of the default trigger a parent that opted in holds on each child: every child event G3 wakes on. */
const DEFAULT_CHILD_TOPICS: readonly ChildWakeTopic[] = [
  "turn.settled",
  "question",
  "approval",
];

/** A child has one parent, so the child alone names its default trigger. */
export const defaultTriggerId = (childSessionId: string): string =>
  `trg_default_${childSessionId}`;

/**
 * The fires of a parent's default triggers on its children alone: the parent
 * wakes this module sends. A watched pull request's default trigger has
 * source `pr`, and its own sender. `alias` names the `trigger_fires` row.
 */
export const defaultFireSql = (alias: string): string =>
  `EXISTS (SELECT 1 FROM triggers d WHERE d.trigger_id = ${alias}.trigger_id
    AND d.origin = 'default' AND d.source = 'session')`;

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

const INSERT_DEFAULT_SQL = `INSERT INTO triggers(trigger_id, session_id,
    source, target_key, target_json, topics_json, delivery, origin,
    created_by, state, created_at, updated_at)
  VALUES (?, ?, 'session', ?, json_object('sessionId', ?), ?, 'queue',
    'default', 'node', 'armed', ?, ?)
  ON CONFLICT DO NOTHING`;

/**
 * Writes the default trigger a child owes its parent when that parent, on
 * this Node, opted in to its children's wakes; returns whether it has one.
 * Session create calls it in the transaction that links the child, so the
 * trigger exists from the child's first moment. Recording a child event
 * calls it too, so a child linked by any other path keeps G3's rule: an
 * opted-in parent wakes on every child. A child on another Node names its
 * parent here, which opted in when it watched the child. A second call
 * changes nothing, and never re-arms a trigger that ended.
 */
export const ensureDefaultTrigger = (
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
      defaultTriggerId(input.childSessionId),
      parentSessionId,
      input.childSessionId,
      input.childSessionId,
      JSON.stringify(DEFAULT_CHILD_TOPICS),
      input.recordedAt,
      input.recordedAt,
    );
  return true;
};

const triggerRowSchema = Schema.Struct({
  sessionId: Schema.String,
  triggerId: Schema.String,
});
const decodeTriggerRow = Schema.decodeUnknownSync(triggerRowSchema);

/** One armed default trigger that wakes its parent on a child's event. */
export type ChildDefaultTrigger = typeof triggerRowSchema.Type;

/** The armed default triggers on a child Session that name `topic`, oldest first. */
export const armedDefaultTriggers = (
  database: DatabaseSync,
  input: { readonly childSessionId: string; readonly topic: ChildWakeTopic },
): readonly ChildDefaultTrigger[] =>
  database
    .prepare(
      `SELECT trigger_id AS triggerId, session_id AS sessionId
      FROM triggers
      WHERE source = 'session' AND target_key = ? AND state = 'armed'
        AND origin = 'default'
        AND EXISTS (SELECT 1 FROM json_each(topics_json) WHERE value = ?)
      ORDER BY rowid`,
    )
    .all(input.childSessionId, input.topic)
    .map((row) => decodeTriggerRow(row));
