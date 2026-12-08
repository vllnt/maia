import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { recordSessionTriggerFires } from "../../../trigger/storage/index.js";

import {
  armedDefaultTriggers,
  type ChildDefaultTrigger,
  type ChildWakeTopic,
  defaultFireSql,
  ensureDefaultTrigger,
} from "./default-triggers.js";

/** How a child's turn ended; each one wakes an opted-in parent. */
export type ChildTurnSettledState =
  "completed" | "failed" | "interrupted" | "outcome-unknown";

/**
 * What a child did that wakes an opted-in parent: a turn ended, or the child
 * waits on a person for a question or an approval. The turn or the approval
 * keys the wake, so one event wakes its parent at most once.
 */
export type ChildWakeEvent =
  | {
      readonly approvalId: string;
      readonly reason: "approval" | "question";
    }
  | {
      readonly childTurnId: string;
      readonly reason: "turn";
      readonly state: ChildTurnSettledState;
    };

/**
 * The most wakes one parent has waiting, of every reason together: recorded
 * and not yet queued, or queued and not yet run. The Node records an event
 * past the cap as `capped` and sends nothing; a waiting wake still reaches
 * the parent, which reads its children then. Half the pending-turn bound of a
 * Session, so a person's turn still fits. A parent's waiting wakes go out in
 * one turn, so the cap also bounds what one wake turn names.
 */
export const MAX_WAITING_CHILD_WAKES = 4;

/** The most wake turns one pass sends; the next commit runs the next pass. */
export const CHILD_WAKE_BATCH = 16;

/** The refusal code of a question or approval wake whose request a person answered, or that ended or expired, before the wake went. */
export const APPROVAL_SETTLED_CODE = "approval_settled";

/** The refusal code of a wake whose parent a person archived before it went. */
export const PARENT_ARCHIVED_CODE = "parent_archived";

/** The refusal code of a wake for a turn a Node stop cut, which the Node's start resumed with a note. */
export const TURN_RESUMED_CODE = "turn_resumed";

const waitingRowSchema = Schema.Struct({
  sameChild: Schema.Number,
  waiting: Schema.Number,
});
const decodeWaitingRow = Schema.decodeUnknownSync(waitingRowSchema);

/** A wake's child fields, kept in its fire's `detail_json`. */
const childSql = (alias: string, field: string): string =>
  `json_extract(${alias}.detail_json, '$.${field}')`;

const WAITING_SQL = `SELECT COUNT(*) AS waiting,
    COALESCE(SUM(${childSql("w", "childSessionId")} = ?), 0) AS sameChild
  FROM trigger_fires w
  LEFT JOIN session_turns t ON t.turn_id = w.wake_turn_id
  WHERE w.session_id = ? AND ${defaultFireSql("w")}
    AND (w.outcome = 'pending' OR (w.outcome = 'delivered' AND t.state = 'queued'))`;

const INSERT_SQL = `INSERT INTO trigger_fires(trigger_id, event_key,
    session_id, topic, detail_json, occurred_at, outcome, created_at,
    updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT DO NOTHING`;

/** How a new event of a child stands against what already waits on its subscriber. */
const waitingOutcome = (
  database: DatabaseSync,
  childSessionId: string,
  subscriberSessionId: string,
): "capped" | "coalesced" | "pending" => {
  const { sameChild, waiting } = decodeWaitingRow(
    database.prepare(WAITING_SQL).get(childSessionId, subscriberSessionId),
  );
  if (sameChild > 0) return "coalesced";
  return waiting >= MAX_WAITING_CHILD_WAKES ? "capped" : "pending";
};

const keyOf = (event: ChildWakeEvent): string =>
  event.reason === "turn" ? event.childTurnId : event.approvalId;

const topicOf = (event: ChildWakeEvent): ChildWakeTopic =>
  event.reason === "turn" ? "turn.settled" : event.reason;

/**
 * Records the wake a child's event owes each trigger on that child, in
 * the transaction that records the event: nothing when the child has no
 * parent on this Node that opted in; `coalesced` when a wake of the same
 * child already waits on the subscriber, which reads the child's current
 * state when it runs; `capped` when the subscriber already has its most
 * wakes waiting; `pending` otherwise. A second record of the same turn or
 * approval changes nothing.
 */
export const recordChildWake = (
  database: DatabaseSync,
  input: ChildWakeEvent & {
    readonly childSessionId: string;
    readonly recordedAt: string;
  },
): void => {
  recordSubscribedWakes(database, input);
};

/**
 * What a child's Node reported of one event, for a parent that cannot read
 * that Node: the turn's result or the request's text, cut to a bound.
 */
export type RemoteChildWakeEvent = ChildWakeEvent & {
  readonly childDetail?: string;
};

/**
 * Records the wake an event of a child on another Node owes its parent here,
 * by the same rules as a local child's: the parent's Node read the event from
 * the child's Node, and names that Node.
 */
export const recordRemoteChildWake = (
  database: DatabaseSync,
  input: RemoteChildWakeEvent & {
    readonly childNode: string;
    readonly childSessionId: string;
    readonly parentSessionId: string;
    readonly recordedAt: string;
  },
): void => {
  recordSubscribedWakes(database, input);
};

type SubscribedWakeInput = RemoteChildWakeEvent & {
  readonly childNode?: string;
  readonly childSessionId: string;
  readonly parentSessionId?: string;
  readonly recordedAt: string;
};

/** What a fire of a child's event keeps of it: the child, the turn or request, how the turn ended, and the other Node that holds the child. */
const detailOf = (input: SubscribedWakeInput): string =>
  JSON.stringify({
    approvalId: input.reason === "turn" ? undefined : input.approvalId,
    childDetail: input.childDetail,
    childNode: input.childNode,
    childSessionId: input.childSessionId,
    childTurnId: input.reason === "turn" ? input.childTurnId : undefined,
    reason: input.reason,
    turnState: input.reason === "turn" ? input.state : undefined,
  });

/**
 * Records the fires a child's event owes: one per armed default trigger on
 * the child that names its topic, after making sure the parent's default
 * one exists; then, for a child on this Node, the fires of the triggers a
 * person or an agent armed on it.
 */
const recordSubscribedWakes = (
  database: DatabaseSync,
  input: SubscribedWakeInput,
): void => {
  const topic = topicOf(input);
  if (ensureDefaultTrigger(database, input))
    armedDefaultTriggers(database, {
      childSessionId: input.childSessionId,
      topic,
    }).forEach((trigger) => {
      recordDefaultWake(database, { ...input, topic, trigger });
    });
  if (input.childNode === undefined)
    recordSessionTriggerFires(database, {
      detailJson: detailOf(input),
      eventKey: keyOf(input),
      recordedAt: input.recordedAt,
      targetSessionId: input.childSessionId,
      topic,
    });
};

/** One default trigger's fire for a child's event, with the outcome its parent's waiting wakes give it. */
const recordDefaultWake = (
  database: DatabaseSync,
  input: SubscribedWakeInput & {
    readonly topic: ChildWakeTopic;
    readonly trigger: ChildDefaultTrigger;
  },
): void => {
  const { sessionId, triggerId } = input.trigger;
  database
    .prepare(INSERT_SQL)
    .run(
      triggerId,
      keyOf(input),
      sessionId,
      input.topic,
      detailOf(input),
      input.recordedAt,
      waitingOutcome(database, input.childSessionId, sessionId),
      input.recordedAt,
      input.recordedAt,
    );
};

const wakeRowSchema = Schema.Struct({
  approvalId: Schema.NullOr(Schema.String),
  childDetail: Schema.NullOr(Schema.String),
  childNode: Schema.NullOr(Schema.String),
  childSessionId: Schema.String,
  childTurnId: Schema.NullOr(Schema.String),
  reason: Schema.Literals(["approval", "question", "turn"]),
  state: Schema.NullOr(
    Schema.Literals(["completed", "failed", "interrupted", "outcome-unknown"]),
  ),
});
const decodeWakeRow = Schema.decodeUnknownSync(wakeRowSchema);

/** One event a wake turn names: the child, the other Node that holds it if any, and what it did. */
export type ChildWake = RemoteChildWakeEvent & {
  readonly childNode?: string;
  readonly childSessionId: string;
};

const wakeOf = (row: typeof wakeRowSchema.Type): ChildWake => {
  const node = {
    ...(row.childNode === null ? {} : { childNode: row.childNode }),
    ...(row.childDetail === null ? {} : { childDetail: row.childDetail }),
  };
  if (row.reason === "turn")
    return {
      ...node,
      childSessionId: row.childSessionId,
      childTurnId: row.childTurnId ?? "",
      reason: row.reason,
      state: row.state ?? "outcome-unknown",
    };
  return {
    ...node,
    approvalId: row.approvalId ?? "",
    childSessionId: row.childSessionId,
    reason: row.reason,
  };
};

const batchRowSchema = Schema.Struct({
  batchKey: Schema.String,
  parentSessionId: Schema.String,
  rowId: Schema.Number,
});
const decodeBatchRow = Schema.decodeUnknownSync(batchRowSchema);

/**
 * The pending wakes of one parent that go out in one turn. `batchKey` names
 * that turn's command, so a retry finds the turn a first send queued;
 * `rowId` is the batch's place in the scan.
 */
export type PendingChildWakeBatch = typeof batchRowSchema.Type & {
  readonly wakes: readonly ChildWake[];
};

const unbatchedRowSchema = Schema.Struct({
  parentSessionId: Schema.String,
  wakeKey: Schema.String,
});
const decodeUnbatchedRow = Schema.decodeUnknownSync(unbatchedRowSchema);

/**
 * Gives each parent with pending wakes and no batch in flight one batch of
 * them all, keyed by its oldest wake. A parent with a batch in flight keeps
 * its newer wakes for the next one, so a batch never changes once named.
 */
export const assignChildWakeBatches = (database: DatabaseSync): void => {
  const firsts = new Map<string, string>();
  database
    .prepare(
      `SELECT session_id AS parentSessionId, event_key AS wakeKey
      FROM trigger_fires f
      WHERE outcome = 'pending' AND batch_key IS NULL AND ${defaultFireSql("f")}
        AND session_id NOT IN (
          SELECT session_id FROM trigger_fires b
          WHERE outcome = 'pending' AND batch_key IS NOT NULL
            AND ${defaultFireSql("b")})
      ORDER BY rowid`,
    )
    .all()
    .map((row) => decodeUnbatchedRow(row))
    .forEach(({ parentSessionId, wakeKey }) => {
      if (!firsts.has(parentSessionId)) firsts.set(parentSessionId, wakeKey);
    });
  const assign = database.prepare(
    `UPDATE trigger_fires AS f SET batch_key = ?
    WHERE session_id = ? AND outcome = 'pending' AND batch_key IS NULL
      AND ${defaultFireSql("f")}`,
  );
  firsts.forEach((batchKey, parentSessionId) => {
    assign.run(batchKey, parentSessionId);
  });
};

/** The pending wakes one batch names, in the order they came. */
const batchWakes = (
  database: DatabaseSync,
  batchKey: string,
): readonly ChildWake[] =>
  database
    .prepare(
      `SELECT ${childSql("f", "reason")} AS reason,
        ${childSql("f", "childSessionId")} AS childSessionId,
        ${childSql("f", "childNode")} AS childNode,
        ${childSql("f", "childDetail")} AS childDetail,
        ${childSql("f", "childTurnId")} AS childTurnId,
        ${childSql("f", "approvalId")} AS approvalId,
        ${childSql("f", "turnState")} AS state
      FROM trigger_fires f WHERE batch_key = ? AND outcome = 'pending'
      ORDER BY rowid`,
    )
    .all(batchKey)
    .map((wake) => wakeOf(decodeWakeRow(wake)));

/**
 * At most `CHILD_WAKE_BATCH` batches of pending wakes, in the order their
 * oldest wake came, starting after the row `afterRowId` names and
 * wrapping to the first row past the end. The sender passes the last row it
 * handled, so a batch the queue refuses for now (a stopped parent, a
 * limited account) never keeps another parent's batch out of every pass.
 * Whether a parent takes a turn is the turn queue's decision, not this
 * list's.
 */
export const listPendingChildWakes = (
  database: DatabaseSync,
  afterRowId: number,
): readonly PendingChildWakeBatch[] =>
  database
    .prepare(
      `SELECT batch_key AS batchKey, session_id AS parentSessionId,
        MIN(rowid) AS rowId
      FROM trigger_fires f
      WHERE outcome = 'pending' AND batch_key IS NOT NULL
        AND ${defaultFireSql("f")}
      GROUP BY batch_key, session_id
      ORDER BY rowId <= ?, rowId LIMIT ?`,
    )
    .all(afterRowId, CHILD_WAKE_BATCH)
    .map((row) => {
      const batch = decodeBatchRow(row);
      return { ...batch, wakes: batchWakes(database, batch.batchKey) };
    });

/**
 * Refuses the pending wakes of archived parents with `parent_archived`: an
 * archived Session never runs again, so its wakes would wait forever.
 */
export const refuseArchivedParentWakes = (
  database: DatabaseSync,
  recordedAt: string,
): void => {
  database
    .prepare(
      `UPDATE trigger_fires AS f SET outcome = 'refused',
        refusal_code = ?, updated_at = ?
      WHERE outcome = 'pending' AND ${defaultFireSql("f")} AND session_id IN (
        SELECT session_id FROM sessions WHERE archived_at IS NOT NULL)`,
    )
    .run(PARENT_ARCHIVED_CODE, recordedAt);
};

/**
 * Refuses with `approval_settled` the pending wakes of questions and
 * approvals that no longer wait: answered, cancelled or past their expiry.
 * The parent would find nothing to do. A wake already named in a batch is
 * left to its batch, so the turn a send may have queued settles it whole.
 */
export const refuseSettledApprovalWakes = (
  database: DatabaseSync,
  recordedAt: string,
): void => {
  database
    .prepare(
      `UPDATE trigger_fires AS f SET outcome = 'refused',
        refusal_code = ?, updated_at = ?
      WHERE outcome = 'pending' AND batch_key IS NULL AND ${defaultFireSql("f")}
        AND ${childSql("f", "approvalId")} IN (
        SELECT approval_id FROM session_approvals
        WHERE status <> 'pending' OR expires_at <= ?)`,
    )
    .run(APPROVAL_SETTLED_CODE, recordedAt, recordedAt);
};

/**
 * Refuses with `turn_resumed` the pending wakes of a child turn a Node stop
 * cut, once the start queued the child's resume note: the child goes on, and
 * its parent wakes when the note's turn ends rather than for an outcome
 * nobody knows. A wake already named in a batch stays with its batch.
 */
export const refuseResumedTurnWakes = (
  database: DatabaseSync,
  input: { readonly childTurnId: string; readonly recordedAt: string },
): void => {
  database
    .prepare(
      `UPDATE trigger_fires AS f SET outcome = 'refused',
        refusal_code = ?, updated_at = ?
      WHERE outcome = 'pending' AND batch_key IS NULL AND ${defaultFireSql("f")}
        AND ${childSql("f", "childTurnId")} = ?`,
    )
    .run(TURN_RESUMED_CODE, input.recordedAt, input.childTurnId);
};

const revivedRowSchema = Schema.Struct({ rowId: Schema.Number });
const decodeRevivedRow = Schema.decodeUnknownSync(revivedRowSchema);

/**
 * The newest still-due `coalesced` event of each child whose last wake on
 * its parent never reached it: refused for any reason but an archived
 * parent, or delivered with a turn the queue ended before it ran (a
 * cancelled wake turn). Those events sat behind that wake, so nothing else
 * tells the parent of them.
 */
const ORPHANED_SQL = `SELECT MAX(c.rowid) AS rowId FROM trigger_fires c
  JOIN trigger_fires l ON l.rowid = (
    SELECT MAX(x.rowid) FROM trigger_fires x
    WHERE x.session_id = c.session_id AND x.trigger_id = c.trigger_id
      AND x.outcome NOT IN ('coalesced', 'capped'))
  LEFT JOIN session_turns t ON t.turn_id = l.wake_turn_id
  WHERE c.outcome = 'coalesced' AND c.rowid > l.rowid
    AND ${defaultFireSql("c")}
    AND ((l.outcome = 'refused' AND l.refusal_code <> ?)
      OR (l.outcome = 'delivered' AND t.state = 'failed'
        AND t.runtime_turn_id IS NULL))
    AND (${childSql("c", "approvalId")} IS NULL
      OR ${childSql("c", "approvalId")} IN (
        SELECT approval_id FROM session_approvals
        WHERE status = 'pending' AND expires_at > ?))
  GROUP BY c.session_id, c.trigger_id`;

/**
 * Returns to `pending` the newest still-due event that coalesced behind a
 * wake that never reached the parent, one per child, so a refused or
 * cancelled wake never loses what came after it. It takes the refused
 * wake's place, so the cap holds.
 */
export const reviveCoalescedWakes = (
  database: DatabaseSync,
  recordedAt: string,
): void => {
  const revive = database.prepare(
    `UPDATE trigger_fires SET outcome = 'pending', updated_at = ?
    WHERE rowid = ? AND outcome = 'coalesced'`,
  );
  database
    .prepare(ORPHANED_SQL)
    .all(PARENT_ARCHIVED_CODE, recordedAt)
    .forEach((row) => {
      revive.run(recordedAt, decodeRevivedRow(row).rowId);
    });
};

const turnRowSchema = Schema.Struct({ turnId: Schema.String });
const decodeTurnRow = Schema.decodeUnknownSync(turnRowSchema);

/** The parent turn a wake batch's command already queued, if a send got that far. */
export const findChildWakeTurn = (
  database: DatabaseSync,
  input: { readonly commandId: string; readonly parentSessionId: string },
): string | undefined => {
  const row = database
    .prepare(
      `SELECT turn_id AS turnId FROM session_turns
      WHERE session_id = ? AND command_id = ?`,
    )
    .get(input.parentSessionId, input.commandId);
  return row === undefined ? undefined : decodeTurnRow(row).turnId;
};

/** Settles a pending batch: delivered with its parent turn, or refused with the code the queue gave. */
export const settleChildWake = (
  database: DatabaseSync,
  input: {
    readonly batchKey: string;
    readonly recordedAt: string;
  } & ({ readonly refusalCode: string } | { readonly wakeTurnId: string }),
): void => {
  const delivered = "wakeTurnId" in input;
  database
    .prepare(
      `UPDATE trigger_fires SET outcome = ?,
        wake_turn_id = NULLIF(?, ''), refusal_code = NULLIF(?, ''),
        updated_at = ?
      WHERE batch_key = ? AND outcome = 'pending'`,
    )
    .run(
      delivered ? "delivered" : "refused",
      delivered ? input.wakeTurnId : "",
      delivered ? "" : input.refusalCode.slice(0, 64),
      input.recordedAt,
      input.batchKey,
    );
};
