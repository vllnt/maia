import { BOARD_TASK_PRIORITIES } from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

const taskRowSchema = Schema.Struct({
  assignee: Schema.NullOr(Schema.String),
  authorJson: Schema.NullOr(Schema.String),
  claimantJson: Schema.NullOr(Schema.String),
  claimedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  /** The state the task reads in now; null on a Run ledger task. */
  effectiveState: Schema.NullOr(Schema.String),
  id: Schema.String,
  labelsJson: Schema.String,
  leaseExpiresAt: Schema.NullOr(Schema.String),
  ledgerRevision: Schema.NullOr(Schema.Number),
  ledgerUpdatedAt: Schema.NullOr(Schema.String),
  needsJson: Schema.String,
  outcome: Schema.NullOr(Schema.String),
  path: Schema.String,
  personAssignee: Schema.NullOr(Schema.String),
  priority: Schema.NullOr(Schema.Literals(BOARD_TASK_PRIORITIES)),
  revision: Schema.NullOr(Schema.Number),
  runId: Schema.NullOr(Schema.String),
  sequence: Schema.Number,
  state: Schema.NullOr(Schema.String),
  text: Schema.String,
  tokenDigest: Schema.NullOr(Schema.String),
  updatedAt: Schema.NullOr(Schema.String),
  workspaceId: Schema.String,
});

export type TaskRow = typeof taskRowSchema.Type;

export const decodeTaskRow = Schema.decodeUnknownSync(taskRowSchema);

/**
 * The state a board task reads in now, so no timer writes. A lease claim
 * lapses to `ready` when its lease ends or its claimant Session ended after
 * it claimed: stopped, failed or deleted, even if the Session resumed since.
 * A claim with no lease holds until its Session ends, and a claim in review
 * holds past its lease until its Session ends; then the task reads
 * `blocked`, a hold for a person, and never returns to the pool unseen.
 */
export const EFFECTIVE_STATE = `CASE
  WHEN t.state = 'claimed' AND (t.lease_expires_at <= :now
    OR (t.lease_expires_at IS NOT NULL AND t.claimant_session_ended = 1)) THEN 'ready'
  WHEN t.state IN ('claimed', 'in_review')
    AND t.claimant_session_ended = 1 THEN 'blocked'
  ELSE t.state END`;

/** A claim a Session holds now: made by a Session, live and not in review. */
export const HELD = `(t.claimant_session_id IS NOT NULL
  AND ${EFFECTIVE_STATE} = 'claimed')`;

/** A ready claim's order: the highest priority first. */
export const PRIORITY_RANK = `CASE t.priority ${BOARD_TASK_PRIORITIES.map(
  (priority, rank) => `WHEN '${priority}' THEN ${String(rank)}`,
).join(" ")} END`;

/** Task threads with their root message, the task row or the ledger task, and the tasks it needs in order. */
export const TASK_SELECT = `
SELECT th.thread_id AS id, th.sequence, th.path, th.created_at AS createdAt,
  b.workspace_id AS workspaceId,
  m.body AS text, m.labels AS labelsJson, m.author AS authorJson,
  t.state, t.revision, t.assignee, t.claimant AS claimantJson,
  t.person_assignee AS personAssignee, t.priority,
  (SELECT json_group_array(n.needed_task_id ORDER BY n.position)
   FROM board_task_needs n WHERE n.task_id = th.thread_id) AS needsJson,
  t.claim_token_digest AS tokenDigest, t.claimed_at AS claimedAt,
  t.lease_expires_at AS leaseExpiresAt, t.outcome, t.updated_at AS updatedAt,
  lt.run_id AS runId, lt.revision AS ledgerRevision, lt.updated_at AS ledgerUpdatedAt,
  ${EFFECTIVE_STATE} AS effectiveState
FROM board_threads th
JOIN boards b ON b.board_id = th.board_id
JOIN board_messages m ON m.message_id = th.thread_id
LEFT JOIN board_tasks t ON t.thread_id = th.thread_id
LEFT JOIN run_ledger_tasks lt ON lt.task_id = th.ledger_task_id
WHERE (t.thread_id IS NOT NULL OR th.ledger_task_id IS NOT NULL)`;

/** Labels a task must all carry, matched on key and value against its root message. */
export const LABELS_MATCH = `NOT EXISTS (
  SELECT 1 FROM json_each(:labels) AS want WHERE NOT EXISTS (
    SELECT 1 FROM json_each(m.labels) AS have
    WHERE json_extract(have.value, '$.key') = json_extract(want.value, '$.key')
      AND json_extract(have.value, '$.value') = json_extract(want.value, '$.value')))`;

/** The path itself and every path below it, on whole segments; `''` matches every path. */
export const PATH_MATCH = `(:path = '' OR th.path = :path
  OR substr(th.path, 1, length(:path) + 1) = :path || '/')`;

export const decodeTaskRows = (rows: readonly unknown[]): readonly TaskRow[] =>
  rows.map((row) => decodeTaskRow(row));

export const taskNotFound = () =>
  makeNodeRuntimeError("resource_not_found", "The board task was not found.");
