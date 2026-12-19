import type { DatabaseSync } from "node:sqlite";

import {
  type EventEnvelope,
  storedWebhookSpecSchema,
  type WebhookSpec,
} from "@maiaos/protocol";

import { decodeJsonObject } from "../../canonical-json/index.js";
import {
  cursorPosition,
  foldRunningSessions,
  journalHead,
  latestKindsIn,
  listRunningSessions,
  runningSessionsMark,
} from "../../events/index.js";
import { SOURCE_KINDS } from "../hook/index.js";

/** Parked deliveries a hook keeps; older ones drop and `droppedParked` counts them. */
export const MAX_PARKED = 100;
export const MAX_ATTEMPTS = 10;
const BACKOFF_BASE_MILLISECONDS = 1000;
const BACKOFF_CAP_MILLISECONDS = 300_000;

export type ActiveHook = {
  readonly actorId: string;
  readonly createdAt: string;
  readonly cursor: string;
  readonly id: string;
  readonly spec: WebhookSpec;
  readonly startSequence: bigint;
};

export type Claimed = {
  readonly actorId: string;
  readonly attempts: number;
  readonly bodyJson?: string;
  readonly deliveryId: string;
  readonly eventId: string;
  readonly kind: string;
  readonly spec: WebhookSpec;
  readonly webhookId: string;
};

export type Settlement =
  | { readonly errorClass: string; readonly kind: "dead" | "retry" }
  | { readonly errorClass: string; readonly kind: "denied" }
  | { readonly kind: "delivered" };

const text = String;

/** A stored spec, under the signing rule or the wider one before it; a send checks the variable name before it reads anything. */
const specOf = (row: Record<string, unknown>): undefined | WebhookSpec => {
  const parsed = storedWebhookSpecSchema.safeParse(
    decodeJsonObject(text(row.specJson)),
  );
  return parsed.success ? parsed.data : undefined;
};

const hookOf = (row: Record<string, unknown>): ActiveHook[] => {
  const spec = specOf(row);
  return spec === undefined
    ? []
    : [
        {
          actorId: text(row.actorId),
          createdAt: text(row.createdAt),
          cursor: text(row.cursor),
          id: text(row.id),
          spec,
          startSequence: BigInt(text(row.startSequence)),
        },
      ];
};

/** Active hooks, oldest first. A hook with a malformed spec row fails closed and drops out. */
export const listActiveHooks = (database: DatabaseSync): ActiveHook[] =>
  database
    .prepare(
      `SELECT webhook_id AS id, actor_id AS actorId, spec_json AS specJson,
        cursor, created_at AS createdAt, start_sequence AS startSequence FROM webhooks
       WHERE state = 'active' ORDER BY sequence`,
    )
    .all()
    .flatMap(hookOf);

export const setCursor = (
  database: DatabaseSync,
  input: {
    readonly cursor: string;
    readonly now: string;
    readonly webhookId: string;
  },
): void => {
  database
    .prepare(
      "UPDATE webhooks SET cursor = ?, updated_at = ? WHERE webhook_id = ? AND state = 'active'",
    )
    .run(input.cursor, input.now, input.webhookId);
};

/** Whether a hook still delivers; a removed hook never sends again. */
export const isHookActive = (
  database: DatabaseSync,
  webhookId: string,
): boolean =>
  database
    .prepare(
      "SELECT 1 AS found FROM webhooks WHERE webhook_id = ? AND state = 'active'",
    )
    .get(webhookId) !== undefined;

const ENQUEUE_SQL = `INSERT OR IGNORE INTO webhook_deliveries(delivery_id, webhook_id, event_id, kind,
  state, attempts, next_attempt_at, body_json, created_at, updated_at)
  SELECT ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?
  WHERE EXISTS (SELECT 1 FROM webhooks WHERE webhook_id = ? AND state = 'active')`;

/** One delivery per hook and event; a second insert for the same pair adds nothing. */
export const enqueueDelivery = (
  database: DatabaseSync,
  input: {
    readonly bodyJson: string;
    readonly deliveryId: string;
    readonly eventId: string;
    readonly kind: string;
    readonly now: string;
    readonly webhookId: string;
  },
): boolean =>
  Number(
    database
      .prepare(ENQUEUE_SQL)
      .run(
        input.deliveryId,
        input.webhookId,
        input.eventId,
        input.kind,
        input.now,
        input.bodyJson,
        input.now,
        input.now,
        input.webhookId,
      ).changes,
  ) > 0;

/** A restart treats every send in flight as due again: same row, same event ID, attempts kept. */
export const recoverInFlight = (
  database: DatabaseSync,
  now: string,
): number => {
  // A send cut off at its last attempt parks: another claim would pass the cap.
  const parkedHooks = database
    .prepare(
      "SELECT DISTINCT webhook_id AS id FROM webhook_deliveries WHERE state = 'in_flight' AND attempts >= ?",
    )
    .all(MAX_ATTEMPTS)
    .map((row) => String(row.id));
  const parked = database
    .prepare(
      `UPDATE webhook_deliveries SET state = 'dead', next_attempt_at = NULL,
         error_class = 'interrupted', updated_at = ?
       WHERE state = 'in_flight' AND attempts >= ?`,
    )
    .run(now, MAX_ATTEMPTS).changes;
  parkedHooks.forEach((webhookId) => {
    trimParked(database, webhookId, now);
  });
  const requeued = database
    .prepare(
      `UPDATE webhook_deliveries SET state = 'retry', next_attempt_at = ?,
         error_class = 'interrupted', updated_at = ? WHERE state = 'in_flight'`,
    )
    .run(now, now).changes;
  return Number(parked) + Number(requeued);
};

const claimRows = (database: DatabaseSync, now: string, limit: number) =>
  database
    .prepare(
      `SELECT d.delivery_id AS deliveryId, d.event_id AS eventId, d.kind, d.attempts,
         d.body_json AS bodyJson, h.webhook_id AS webhookId, h.actor_id AS actorId,
         h.spec_json AS specJson
       FROM webhook_deliveries d JOIN webhooks h ON h.webhook_id = d.webhook_id
       WHERE h.state = 'active' AND d.state IN ('pending', 'retry')
         AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= ?)
         AND NOT EXISTS (
           SELECT 1 FROM webhook_deliveries s
           WHERE s.webhook_id = d.webhook_id AND s.state = 'in_flight')
         AND d.sequence = (
           SELECT MIN(x.sequence) FROM webhook_deliveries x
           WHERE x.webhook_id = d.webhook_id
             AND x.state IN ('pending', 'retry', 'in_flight'))
       ORDER BY d.sequence LIMIT ?`,
    )
    .all(now, limit);

const claimOne = (
  database: DatabaseSync,
  row: Record<string, unknown>,
  now: string,
): Claimed[] => {
  const spec = specOf(row);
  if (spec === undefined) return [];
  const deliveryId = text(row.deliveryId);
  database
    .prepare(
      `UPDATE webhook_deliveries SET state = 'in_flight', attempts = attempts + 1,
         updated_at = ? WHERE delivery_id = ?`,
    )
    .run(now, deliveryId);
  return [
    {
      actorId: text(row.actorId),
      attempts: Number(row.attempts) + 1,
      ...(row.bodyJson === null ? {} : { bodyJson: text(row.bodyJson) }),
      deliveryId,
      eventId: text(row.eventId),
      kind: text(row.kind),
      spec,
      webhookId: text(row.webhookId),
    },
  ];
};

/**
 * Admits the due head of each hook's queue, so a hook has one send at a time and
 * a newer event never passes an older retry. Each becomes `in_flight` with its
 * attempt counted, in one write. A removal runs under the same lock, so a hook removed
 * before this write sends nothing and one removed after has a send already
 * admitted (whose outcome stays uncertain by design).
 */
export const claimDue = (
  database: DatabaseSync,
  input: { readonly limit: number; readonly now: string },
): Claimed[] =>
  claimRows(database, input.now, input.limit).flatMap((row) =>
    claimOne(database, row, input.now),
  );

/** Full jitter: a random wait up to the capped exponential step. */
export const backoffMilliseconds = (
  attempts: number,
  random: () => number,
): number =>
  Math.floor(
    random() *
      Math.min(
        BACKOFF_CAP_MILLISECONDS,
        BACKOFF_BASE_MILLISECONDS * 2 ** Math.max(0, attempts - 1),
      ),
  );

const trimParked = (
  database: DatabaseSync,
  webhookId: string,
  now: string,
): void => {
  const removed = Number(
    database
      .prepare(
        `DELETE FROM webhook_deliveries WHERE state = 'dead' AND webhook_id = ?1
           AND delivery_id IN (
             SELECT delivery_id FROM webhook_deliveries
             WHERE webhook_id = ?1 AND state = 'dead'
             ORDER BY sequence DESC LIMIT -1 OFFSET ?2)`,
      )
      .run(webhookId, MAX_PARKED).changes,
  );
  if (removed > 0)
    database
      .prepare(
        "UPDATE webhooks SET dropped_parked = dropped_parked + ?, updated_at = ? WHERE webhook_id = ?",
      )
      .run(removed, now, webhookId);
};

const noteHookOutcome = (
  database: DatabaseSync,
  input: {
    readonly errorClass: string;
    readonly now: string;
    readonly webhookId: string;
  },
): void => {
  database
    .prepare(
      "UPDATE webhooks SET last_error_class = NULLIF(?, ''), updated_at = ? WHERE webhook_id = ?",
    )
    .run(input.errorClass, input.now, input.webhookId);
};

const stateOf = (
  claimed: Claimed,
  settlement: Settlement,
): "dead" | Settlement["kind"] =>
  settlement.kind === "retry" && claimed.attempts >= MAX_ATTEMPTS
    ? "dead"
    : settlement.kind;

/** Records the outcome of one admitted send; a delivery removed meanwhile stays gone. */
export const settleDelivery = (
  database: DatabaseSync,
  input: {
    readonly claimed: Claimed;
    readonly delayMilliseconds: number;
    readonly now: string;
    readonly settlement: Settlement;
  },
): void => {
  const { claimed, delayMilliseconds, now, settlement } = input;
  const state = stateOf(claimed, settlement);
  const next =
    state === "retry"
      ? new Date(Date.parse(now) + delayMilliseconds).toISOString()
      : "";
  const errorClass =
    settlement.kind === "delivered" ? "" : settlement.errorClass;
  const changed = Number(
    database
      .prepare(
        `UPDATE webhook_deliveries SET state = ?, next_attempt_at = NULLIF(?, ''),
           error_class = NULLIF(?, ''), updated_at = ?
         WHERE delivery_id = ? AND state = 'in_flight'`,
      )
      .run(state, next, errorClass, now, claimed.deliveryId).changes,
  );
  if (changed === 0) return;
  noteHookOutcome(database, { errorClass, now, webhookId: claimed.webhookId });
  trimFor(database, { now, state, webhookId: claimed.webhookId });
};

const trimFor = (
  database: DatabaseSync,
  input: {
    readonly now: string;
    readonly state: string;
    readonly webhookId: string;
  },
): void => {
  const { now, state, webhookId } = input;
  if (state === "dead") trimParked(database, webhookId, now);
  if (state === "delivered" || state === "denied")
    trimSettled(database, webhookId, now);
};

/** Settled deliveries a hook keeps: the newest 100, none older than 7 days. */
export const MAX_SETTLED = 100;
const SETTLED_RETENTION_MILLISECONDS = 7 * 24 * 60 * 60 * 1000;

const retentionCutoff = (now: string): string =>
  new Date(Date.parse(now) - SETTLED_RETENTION_MILLISECONDS).toISOString();

const trimSettled = (
  database: DatabaseSync,
  webhookId: string,
  now: string,
): void => {
  database
    .prepare(
      `DELETE FROM webhook_deliveries WHERE webhook_id = ?1
         AND state IN ('delivered', 'denied')
         AND (updated_at < ?2 OR delivery_id IN (
           SELECT delivery_id FROM webhook_deliveries
           WHERE webhook_id = ?1 AND state IN ('delivered', 'denied')
           ORDER BY sequence DESC LIMIT -1 OFFSET ?3))`,
    )
    .run(webhookId, retentionCutoff(now), MAX_SETTLED);
};

/** Drops settled rows past the retention window for every hook, so an idle hook ages out too. */
export const trimExpiredSettled = (
  database: DatabaseSync,
  now: string,
): void => {
  database
    .prepare(
      `DELETE FROM webhook_deliveries
       WHERE state IN ('delivered', 'denied') AND updated_at < ?`,
    )
    .run(retentionCutoff(now));
};

/** Notes that the journal expired events this hook had not read: the oldest sequence that remained and one more reset. */
export const noteGap = (
  database: DatabaseSync,
  input: {
    readonly now: string;
    readonly oldest: string;
    readonly webhookId: string;
  },
): void => {
  database
    .prepare(
      `UPDATE webhooks SET gap_oldest = ?, gap_resets = gap_resets + 1, updated_at = ?
       WHERE webhook_id = ?`,
    )
    .run(input.oldest, input.now, input.webhookId);
};

/** Rows a hook may hold waiting to send; ingestion stops there and the journal keeps the rest. */
export const MAX_PENDING = 1000;

/** Rows of one hook that wait for a send or sit in one. */
export const countOpen = (database: DatabaseSync, webhookId: string): number =>
  Number(
    database
      .prepare(
        `SELECT count(*) AS count FROM webhook_deliveries
         WHERE webhook_id = ? AND state IN ('pending', 'retry', 'in_flight')`,
      )
      .get(webhookId)?.count ?? 0,
  );

/** Deliveries in flight now; the engine admits no more than its bound. */
export const countInFlight = (database: DatabaseSync): number =>
  Number(
    database
      .prepare(
        "SELECT count(*) AS count FROM webhook_deliveries WHERE state = 'in_flight'",
      )
      .get()?.count ?? 0,
  );

/** Kinds that start a running episode, and kinds that end one. */
const RUNNING_KINDS = new Set([
  "session.runtime.resumed",
  "session.runtime.started",
]);
const ENDING_KINDS = new Set(["session.archived", "session.stopped"]);

/** Hands each Session's latest lifecycle event in (after, through] to `apply`: true for a start or resume, false for a stop or archive. */
const foldLatest = (
  database: DatabaseSync,
  range: { readonly after: bigint; readonly through: bigint },
  apply: (sessionId: string, running: boolean) => void,
): void => {
  latestKindsIn(database, {
    ...range,
    kinds: [...RUNNING_KINDS, ...ENDING_KINDS],
  }).forEach(({ id, kind }) => {
    apply(id, RUNNING_KINDS.has(kind));
  });
};

/**
 * Seeds a new hook: the Sessions the Node's running set holds, then the
 * journal's events after that set's mark, through the head. The notes match
 * what reading the whole journal would give, also after a prune, and the
 * mark sits at the head, where the hook starts.
 */
export const seedNewHook = (
  database: DatabaseSync,
  webhookId: string,
): void => {
  const mark = runningSessionsMark(database);
  const insert = database.prepare(
    "INSERT OR IGNORE INTO webhook_session_running(webhook_id, session_id) VALUES (?, ?)",
  );
  listRunningSessions(database).forEach((sessionId) => {
    insert.run(webhookId, sessionId);
  });
  database
    .prepare("UPDATE webhooks SET running_through = ? WHERE webhook_id = ?")
    .run(mark, webhookId);
  const head = journalHead(database);
  foldRunningThrough(database, webhookId, head > mark ? head : mark);
};

/** The hook's mark, or nothing for a hook not seeded yet. */
export const markOf = (
  database: DatabaseSync,
  webhookId: string,
): bigint | undefined => {
  const select = database.prepare(
    "SELECT running_through AS through FROM webhooks WHERE webhook_id = ?",
  );
  select.setReadBigInts(true);
  const { through } = select.get(webhookId) ?? {};
  return typeof through === "bigint" ? through : undefined;
};

/**
 * Moves the hook's notes and mark from its mark, or from the journal's
 * start for a hook not seeded yet, through `through`: each Session's latest
 * lifecycle event in that range sets or clears its note. A mark already at
 * or past `through` stays.
 */
export const foldRunningThrough = (
  database: DatabaseSync,
  webhookId: string,
  through: bigint,
): bigint => {
  const mark = markOf(database, webhookId);
  if (mark !== undefined && mark >= through) return mark;
  const insert = database.prepare(
    "INSERT OR IGNORE INTO webhook_session_running(webhook_id, session_id) VALUES (?, ?)",
  );
  const remove = database.prepare(
    "DELETE FROM webhook_session_running WHERE webhook_id = ? AND session_id = ?",
  );
  foldLatest(database, { after: mark ?? 0n, through }, (id, running) => {
    (running ? insert : remove).run(webhookId, id);
  });
  database
    .prepare("UPDATE webhooks SET running_through = ? WHERE webhook_id = ?")
    .run(through, webhookId);
  return through;
};

/**
 * The last journal sequence the hook's notes account for. The first page a
 * hook reads after the upgrade seeds them, once, from the journal through
 * `after`, the position that page read after: nothing later can change the
 * answer, even an event written since the read.
 */
export const runningThrough = (
  database: DatabaseSync,
  webhookId: string,
  after: bigint,
): bigint =>
  markOf(database, webhookId) ?? foldRunningThrough(database, webhookId, after);

/** Moves the hook's mark to the last event it judged; a replayed page never moves it back. */
export const advanceRunningThrough = (
  database: DatabaseSync,
  webhookId: string,
  through: bigint,
): void => {
  database
    .prepare(
      "UPDATE webhooks SET running_through = MAX(running_through, ?) WHERE webhook_id = ? AND running_through IS NOT NULL",
    )
    .run(through, webhookId);
};

/** True when the latest lifecycle event the hook read for the Session started or resumed it. */
export const isNotedRunning = (
  database: DatabaseSync,
  webhookId: string,
  sessionId: string,
): boolean =>
  database
    .prepare(
      "SELECT 1 AS noted FROM webhook_session_running WHERE webhook_id = ? AND session_id = ?",
    )
    .get(webhookId, sessionId) !== undefined;

/** Moves the hook's note past one event, after the hook judged that event. */
export const noteLifecycle = (
  database: DatabaseSync,
  webhookId: string,
  event: EventEnvelope,
): void => {
  if (RUNNING_KINDS.has(event.kind))
    database
      .prepare(
        "INSERT OR IGNORE INTO webhook_session_running(webhook_id, session_id) VALUES (?, ?)",
      )
      .run(webhookId, event.subject.id);
  if (ENDING_KINDS.has(event.kind))
    database
      .prepare(
        "DELETE FROM webhook_session_running WHERE webhook_id = ? AND session_id = ?",
      )
      .run(webhookId, event.subject.id);
};

/** Where a hook would read next: its signed cursor's position, or the journal's start for none or one that fails its checks. */
const readPosition = (
  database: DatabaseSync,
  key: Buffer,
  cursor: string,
): bigint =>
  (cursor === ""
    ? undefined
    : cursorPosition(database, {
        filter: { kinds: SOURCE_KINDS },
        key,
        token: cursor,
      })) ?? 0n;

/**
 * Readies every active hook, in the prune's own transaction, for a prune
 * that deletes the journal through `through`, so no hook needs a deleted
 * event afterwards. A hook not seeded yet, such as one the engine never
 * reached or whose spec no longer parses, seeds through the later of its
 * read position and `through`; a seeded hook folds its notes forward to
 * `through`. The Node's own running set moves first, for hooks added
 * later. A hook does not send the events it had not read when they
 * went; its next read reports the gap.
 */
export const prepareHooksForPrune = (
  database: DatabaseSync,
  key: Buffer,
  through: bigint,
): void => {
  foldRunningSessions(database, {
    kinds: [...RUNNING_KINDS, ...ENDING_KINDS],
    starts: RUNNING_KINDS,
    through,
  });
  database
    .prepare(
      "SELECT webhook_id AS id, cursor FROM webhooks WHERE state = 'active' ORDER BY sequence",
    )
    .all()
    .forEach((row) => {
      const id = String(row.id);
      const read = readPosition(database, key, String(row.cursor));
      const seeded = markOf(database, id) !== undefined;
      foldRunningThrough(
        database,
        id,
        !seeded && read > through ? read : through,
      );
    });
};
