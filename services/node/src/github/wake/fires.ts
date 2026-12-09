import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { archivedProjectForSessionSql } from "../../hold/index.js";

import { wakeTurn } from "./turn.js";

/**
 * A watched pull request wakes its Session through the Node's trigger
 * primitive: each link has one default trigger, owned by the Node, with
 * source `pr` and the link as its target, and each event that may wake the
 * Session is one fire of it. Its trigger and the event name a fire, so a
 * re-poll, a retry or a restart records it once. A fire waits
 * `pending` until a turn carries it: the watcher names a batch of a link's
 * pending fires and sends one turn under a command ID that the batch and the
 * Session's revision derive, then settles the batch `delivered` with that
 * turn. Before each send it looks for a turn under any command of the batch,
 * so a send a stopped Node cut short finds its turn and never sends a second
 * one, and a retry after the Session's revision moved runs its own resume.
 */
export const prTriggerId = (linkId: string): string => `trg_pr_${linkId}`;

/** Every kind of event a watched pull request reports. */
const PR_TOPICS: readonly string[] = [
  "check_failed",
  "checks_awaiting",
  "checks_done",
  "checks_none",
  "checks_passed",
  "closed",
  "comment",
  "conflict",
  "merged",
  "queue_removed",
  "rebase_required",
  "review_approved",
  "review_changes_requested",
];

/** The fires of links' triggers alone, joined to their link as `l`. `alias` names the `trigger_fires` row. */
const linkOfFire = (alias: string): string =>
  `JOIN pr_links l ON ${alias}.trigger_id = 'trg_pr_' || l.link_id`;

const ENSURE_TRIGGER_SQL = `INSERT INTO triggers(trigger_id, session_id,
    source, target_key, target_json, topics_json, delivery, origin,
    created_by, state, created_at, updated_at)
  VALUES (?, ?, 'pr', ?, json_object('linkId', ?), ?, 'queue', 'default',
    'node', 'armed', ?, ?)
  ON CONFLICT DO NOTHING`;

const INSERT_FIRE_SQL = `INSERT INTO trigger_fires(trigger_id, event_key,
    session_id, topic, detail_json, occurred_at, outcome, created_at,
    updated_at)
  VALUES (?, ?, ?, ?, json_object('line', ?), ?, 'pending', ?, ?)
  ON CONFLICT DO NOTHING`;

/** Arms the link's trigger, once: later calls change nothing. */
const ensureTrigger = (
  database: DatabaseSync,
  input: {
    readonly linkId: string;
    readonly now: string;
    readonly sessionId: string;
  },
): void => {
  const { linkId, now, sessionId } = input;
  database
    .prepare(ENSURE_TRIGGER_SQL)
    .run(
      prTriggerId(linkId),
      sessionId,
      linkId,
      linkId,
      JSON.stringify(PR_TOPICS),
      now,
      now,
    );
};

/** One event that wakes the Session: its key, its kind, and the line that names it in a wake turn. */
export type PrWakeEvent = {
  readonly key: string;
  readonly kind: string;
  readonly line: string;
};

/**
 * Records each event as a pending fire of the link's trigger, in the
 * caller's open transaction, arming the trigger first when the link has
 * none. An event the link already fired for adds nothing. Returns whether it
 * added a fire, which moves the Session's `pr.status`.
 */
export const recordPrWakes = (
  database: DatabaseSync,
  input: {
    readonly events: readonly PrWakeEvent[];
    readonly linkId: string;
    readonly now: string;
    readonly sessionId: string;
  },
): boolean => {
  const { events, linkId, now, sessionId } = input;
  if (events.length === 0) return false;
  ensureTrigger(database, input);
  const insert = database.prepare(INSERT_FIRE_SQL);
  const added = events.filter(
    (event) =>
      insert.run(
        prTriggerId(linkId),
        event.key,
        sessionId,
        event.kind,
        event.line,
        now,
        now,
        now,
      ).changes > 0,
  );
  return added.length > 0;
};

/** The keys of the events a link fired for, whatever became of each fire. */
export const listFiredKeys = (
  database: DatabaseSync,
  linkId: string,
): readonly string[] =>
  database
    .prepare("SELECT event_key AS key FROM trigger_fires WHERE trigger_id = ?")
    .all(prTriggerId(linkId))
    .map((row) => Schema.decodeUnknownSync(Schema.String)(row.key));

const unbatchedRowSchema = Schema.Struct({
  eventKey: Schema.String,
  line: Schema.String,
  number: Schema.Number,
  repository: Schema.String,
  round: Schema.Number,
  rowId: Schema.Number,
  triggerId: Schema.String,
});
const decodeUnbatchedRow = Schema.decodeUnknownSync(unbatchedRowSchema);
type UnbatchedRow = typeof unbatchedRowSchema.Type;

const UNBATCHED_SQL = `SELECT f.rowid AS rowId, f.trigger_id AS triggerId,
    f.event_key AS eventKey, json_extract(f.detail_json, '$.line') AS line,
    COALESCE(json_extract(f.detail_json, '$.round'), 0) AS round,
    l.repository, l.number
  FROM trigger_fires f ${linkOfFire("f")}
  WHERE f.outcome = 'pending' AND f.batch_key IS NULL
    AND NOT ${archivedProjectForSessionSql("l.session_id")}
    AND NOT EXISTS (SELECT 1 FROM trigger_fires b
      WHERE b.trigger_id = f.trigger_id AND b.outcome = 'pending'
        AND b.batch_key IS NOT NULL)
  ORDER BY f.rowid`;

/**
 * Names one batch for each link with pending fires and none in flight: its
 * oldest fires, in order, up to what one wake turn carries. A batch never
 * changes once named, so its turn's commands stay the same. The key holds
 * the round of its first fire, so a fire revived after its turn never ran
 * goes out under new commands.
 */
export const assignPrWakeBatches = (database: DatabaseSync): void => {
  const byTrigger = new Map<string, UnbatchedRow[]>();
  database
    .prepare(UNBATCHED_SQL)
    .all()
    .map((row) => decodeUnbatchedRow(row))
    .forEach((row) => {
      byTrigger.set(row.triggerId, [
        ...(byTrigger.get(row.triggerId) ?? []),
        row,
      ]);
    });
  const assign = database.prepare(
    "UPDATE trigger_fires SET batch_key = ? WHERE rowid = ?",
  );
  byTrigger.forEach((rows) => {
    const [first] = rows;
    if (first === undefined) return;
    const { taken } = wakeTurn(
      first,
      rows.map(({ line }) => line),
    );
    const batchKey = `pr:${first.triggerId}:${first.eventKey}:${String(first.round)}`;
    rows.slice(0, taken).forEach(({ rowId }) => {
      assign.run(batchKey, rowId);
    });
  });
};

/** One turn's worth of a link's pending fires. */
export type PendingPrWake = {
  readonly batchKey: string;
  readonly linkId: string;
  readonly sessionId: string;
  readonly text: string;
};

const batchedRowSchema = Schema.Struct({
  batchKey: Schema.String,
  line: Schema.String,
  linkId: Schema.String,
  number: Schema.Number,
  repository: Schema.String,
  sessionId: Schema.String,
});
const decodeBatchedRow = Schema.decodeUnknownSync(batchedRowSchema);

const BATCHED_SQL = `SELECT f.batch_key AS batchKey, f.session_id AS sessionId,
    l.link_id AS linkId, json_extract(f.detail_json, '$.line') AS line,
    l.repository, l.number
  FROM trigger_fires f ${linkOfFire("f")}
  WHERE f.outcome = 'pending' AND f.batch_key IS NOT NULL
    AND NOT ${archivedProjectForSessionSql("l.session_id")}
  ORDER BY f.rowid`;

/** Each batch in flight with its turn's text, oldest first. */
export const listPendingPrWakes = (
  database: DatabaseSync,
): readonly PendingPrWake[] => {
  const batches = new Map<
    string,
    { readonly lines: string[]; readonly row: typeof batchedRowSchema.Type }
  >();
  database
    .prepare(BATCHED_SQL)
    .all()
    .map((row) => decodeBatchedRow(row))
    .forEach((row) => {
      const batch = batches.get(row.batchKey) ?? { lines: [], row };
      batch.lines.push(row.line);
      batches.set(row.batchKey, batch);
    });
  return [...batches.values()].map(({ lines, row }) => ({
    batchKey: row.batchKey,
    linkId: row.linkId,
    sessionId: row.sessionId,
    text: wakeTurn(row, lines).text,
  }));
};

/** What every command of a batch's turn starts with. */
const commandPrefix = (batchKey: string): string =>
  `prwake_${createHash("sha256").update(batchKey).digest("hex").slice(0, 48)}_`;

/**
 * The command of a batch's turn at a Session revision. A retry at the same
 * revision replays the send and any resume it ran; a retry after the
 * revision moved (a stop, a resume a stopped Node cut short) runs its own.
 */
export const prWakeCommandId = (batchKey: string, revision: string): string =>
  `${commandPrefix(batchKey)}${revision}`;

const turnRowSchema = Schema.Struct({ turnId: Schema.String });

/** The turn any command of a batch already queued on its Session, if a send got that far. */
export const findPrWakeTurn = (
  database: DatabaseSync,
  input: { readonly batchKey: string; readonly sessionId: string },
): string | undefined => {
  const prefix = commandPrefix(input.batchKey);
  const row = database
    .prepare(
      `SELECT turn_id AS turnId FROM session_turns
      WHERE session_id = ? AND substr(command_id, 1, ?) = ?
      ORDER BY rowid LIMIT 1`,
    )
    .get(input.sessionId, prefix.length, prefix);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(turnRowSchema)(row).turnId;
};

/** The fires of links' triggers alone. `alias` names the `trigger_fires` row. */
const prFireSql = (alias: string): string =>
  `EXISTS (SELECT 1 FROM triggers t WHERE t.trigger_id = ${alias}.trigger_id
    AND t.source = 'pr' AND t.origin = 'default')`;

/**
 * Returns to `pending`, in a new round, each fire whose wake turn the queue
 * ended before it ran, as a stop does to queued turns: the Session never
 * read it. Returns the links whose wake counts moved.
 */
export const reviveUnreadPrWakes = (
  database: DatabaseSync,
  recordedAt: string,
): readonly PrWakeLink[] =>
  database
    .prepare(
      `UPDATE trigger_fires AS f SET outcome = 'pending', batch_key = NULL,
        wake_turn_id = NULL, updated_at = ?,
        detail_json = json_set(detail_json, '$.round',
          COALESCE(json_extract(detail_json, '$.round'), 0) + 1)
      WHERE outcome = 'delivered' AND ${prFireSql("f")}
        AND wake_turn_id IN (SELECT turn_id FROM session_turns
          WHERE state = 'failed' AND runtime_turn_id IS NULL)
      RETURNING substr(trigger_id, 8) AS linkId, session_id AS sessionId`,
    )
    .all(recordedAt)
    .map((row) => decodeWakeLink(row));

/** The refusal code of a wake whose link a person stopped watching or unlinked before it went. */
const PR_UNWATCHED_CODE = "pr_unwatched";

/**
 * Refuses with `pr_unwatched` the pending fires of links a person stopped
 * watching or unlinked: the person no longer wants the Session woken for
 * that pull request. Returns the links whose wake counts moved.
 */
export const refuseUnwatchedPrWakes = (
  database: DatabaseSync,
  recordedAt: string,
): readonly PrWakeLink[] =>
  database
    .prepare(
      `UPDATE trigger_fires AS f SET outcome = 'refused', refusal_code = ?,
        updated_at = ?
      WHERE outcome = 'pending' AND trigger_id IN (
        SELECT 'trg_pr_' || link_id FROM pr_links
        WHERE watching = 0 OR unlinked_at IS NOT NULL)
      RETURNING substr(trigger_id, 8) AS linkId, session_id AS sessionId`,
    )
    .all(PR_UNWATCHED_CODE, recordedAt)
    .map((row) => decodeWakeLink(row));

/** A link and its Session, whose `pr.status` a change of its wakes moves. */
export type PrWakeLink = {
  readonly linkId: string;
  readonly sessionId: string;
};
const decodeWakeLink = Schema.decodeUnknownSync(
  Schema.Struct({ linkId: Schema.String, sessionId: Schema.String }),
);

/** How a batch ends: a turn carries it, or the Node refused it for good. */
export type PrWakeOutcome =
  { readonly refusalCode: string } | { readonly wakeTurnId: string };

/** The outcome's columns: its name, its turn and its refusal code, each empty where it has none. */
const outcomeColumns = (outcome: PrWakeOutcome) =>
  "wakeTurnId" in outcome
    ? ["delivered", outcome.wakeTurnId, ""]
    : ["refused", "", outcome.refusalCode.slice(0, 64)];

/**
 * Settles a batch in the caller's open transaction: `delivered` with the
 * turn that carries it, or `refused` with the code of a refusal no retry
 * can change. Returns whether it settled any fire, which moves the wake
 * counts `pr.status` shows.
 */
export const settlePrWake = (
  database: DatabaseSync,
  input: {
    readonly batchKey: string;
    readonly outcome: PrWakeOutcome;
    readonly recordedAt: string;
  },
): boolean => {
  const { batchKey, outcome, recordedAt } = input;
  return (
    database
      .prepare(
        `UPDATE trigger_fires SET outcome = ?, wake_turn_id = NULLIF(?, ''),
        refusal_code = NULLIF(?, ''), updated_at = ?
      WHERE batch_key = ? AND outcome = 'pending'`,
      )
      .run(...outcomeColumns(outcome), recordedAt, batchKey).changes > 0
  );
};

const countRowSchema = Schema.Struct({
  n: Schema.Number,
  outcome: Schema.String,
});

/** The count of a link's fires a turn carried, and the count the Node refused. */
export const countPrWakes = (
  database: DatabaseSync,
  linkId: string,
): { readonly delivered: number; readonly refused: number } => {
  const counts = database
    .prepare(
      `SELECT outcome, count(*) AS n FROM trigger_fires
      WHERE trigger_id = ? GROUP BY outcome`,
    )
    .all(prTriggerId(linkId))
    .map((row) => Schema.decodeUnknownSync(countRowSchema)(row));
  const countOf = (outcome: string) =>
    counts.find((entry) => entry.outcome === outcome)?.n ?? 0;
  return { delivered: countOf("delivered"), refused: countOf("refused") };
};
