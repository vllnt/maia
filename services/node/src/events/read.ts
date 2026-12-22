import type { DatabaseSync } from "node:sqlite";

import {
  EVENT_CURSOR_PREFIX,
  eventEnvelopeSchema,
  type EventsReadParameters,
  type EventsReadResult,
  findEventKind,
  MAX_EVENTS_READ_LIMIT,
  MAX_EVENTS_READ_PAGE_BYTES,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  authenticClaims,
  type CursorFilter,
  filterDigest,
  mintCursor,
  verifyCursor,
} from "./cursor/index.js";

/** How long a cursor stays good. A consumer idle for longer restarts from the oldest event. */
const CURSOR_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The most sequence numbers one read examines. The page limit caps
 * matches, not rows scanned, so a journal of events the caller may not see
 * still costs a bounded scan per read.
 */
export const SCAN_WINDOW = 5000n;

/** What one read needs from the Node, taken from the current request. */
export type EventsReadContext = {
  readonly key: Buffer;
  /** The current time as a UTC millisecond ISO string. */
  readonly now: string;
  /**
   * The kinds this request may see: the public kinds the caller's scope
   * allows. A cursor carries no authority, so this set comes from the request
   * every time and never from the cursor.
   */
  readonly visibleKinds: ReadonlySet<string>;
};

const headerSchema = Schema.Struct({
  epoch: Schema.String,
  eventId: Schema.NullOr(Schema.String),
  head: Schema.BigInt,
  nodeId: Schema.String,
  oldest: Schema.NullOr(Schema.BigInt),
});
const eventRowSchema = Schema.Struct({
  aggregateId: Schema.String,
  aggregateSequence: Schema.BigInt,
  aggregateType: Schema.String,
  commandId: Schema.NullOr(Schema.String),
  eventId: Schema.String,
  eventType: Schema.String,
  globalSequence: Schema.BigInt,
  payloadJson: Schema.String,
  schemaVersion: Schema.BigInt,
  source: Schema.String,
  tsMs: Schema.BigInt,
});
const decodeHeader = Schema.decodeUnknownSync(headerSchema);
const decodeEventRow = Schema.decodeUnknownSync(eventRowSchema);
const decodeSeq = Schema.decodeUnknownSync(
  Schema.Struct({ seq: Schema.BigInt }),
);
const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

/** One statement fences the bounds and the page at one SQLite view. */
const pageSql = `
WITH range AS (
  SELECT MAX(?, COALESCE((SELECT MIN(global_sequence) FROM domain_events), 1) - 1) AS start
)
SELECT meta.epoch AS epoch, meta.node_id AS nodeId,
  COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'domain_events'), 0) AS head,
  (SELECT MIN(global_sequence) FROM domain_events) AS oldest,
  page.global_sequence AS globalSequence, page.event_id AS eventId,
  page.source AS source, page.event_type AS eventType,
  page.schema_version AS schemaVersion, page.ts_ms AS tsMs,
  page.aggregate_type AS aggregateType, page.aggregate_id AS aggregateId,
  page.aggregate_sequence AS aggregateSequence, page.command_id AS commandId,
  page.payload_json AS payloadJson
FROM event_journal_meta AS meta LEFT JOIN (
  SELECT domain_events.* FROM domain_events, range
  WHERE global_sequence > range.start AND global_sequence <= range.start + ?
    AND schema_version = (SELECT value FROM json_each(?) WHERE key = event_type)
    AND (? = '' OR (aggregate_type = ? AND aggregate_id = ?))
  ORDER BY global_sequence LIMIT ?
) AS page ON 1
ORDER BY page.global_sequence`;

/** The journal position of an event, or nothing for an ID the journal no longer holds. */
export const sequenceOfId = (
  database: DatabaseSync,
  id: string,
): bigint | undefined => {
  const statement = database.prepare(
    "SELECT global_sequence AS seq FROM domain_events WHERE event_id = ?",
  );
  statement.setReadBigInts(true);
  const row = statement.get(id);
  return row === undefined ? undefined : decodeSeq(row).seq;
};

/** The position of the newest event, or 0 for an empty journal. */
export const journalHead = (database: DatabaseSync): bigint => {
  const statement = database.prepare(
    "SELECT COALESCE(MAX(global_sequence), 0) AS seq FROM domain_events",
  );
  statement.setReadBigInts(true);
  return decodeSeq(statement.get()).seq;
};

/** The newest sequence the journal ever issued; a prune never lowers it, even to an empty journal. */
export const issuedHead = (database: DatabaseSync): bigint => {
  const statement = database.prepare(
    "SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'domain_events'), 0) AS seq",
  );
  statement.setReadBigInts(true);
  return decodeSeq(statement.get()).seq;
};

/** Where the read starts, resolved before the journal bounds come back. */
type Start =
  | { readonly after: bigint; readonly claims?: ClaimedPosition }
  | {
      readonly after?: undefined;
      readonly expired?: ClaimedPosition & { readonly after: bigint };
      readonly fault: "cursor_expired" | "invalid";
    }
  | { readonly after?: undefined };
type ClaimedPosition = { readonly epoch: string; readonly node: string };

const filterOf = (parameters: EventsReadParameters): CursorFilter => ({
  ...(parameters.kinds === undefined ? {} : { kinds: parameters.kinds }),
  ...(parameters.subject === undefined ? {} : { subject: parameters.subject }),
});

/** Where a cursor starts a read; an expired one keeps its position aside, since its time alone ran out. */
const cursorStart = (
  context: EventsReadContext,
  since: string,
  digest: string,
): Start => {
  const check = verifyCursor(context.key, since, { digest, now: context.now });
  if (check.ok) {
    const { epoch, node, seq } = check.claims;
    return { after: BigInt(seq), claims: { epoch, node } };
  }
  if (check.reason === "invalid_cursor") return { fault: "invalid" };
  const claims = authenticClaims(context.key, since, digest);
  return claims === undefined
    ? { fault: check.reason }
    : {
        expired: {
          after: BigInt(claims.seq),
          epoch: claims.epoch,
          node: claims.node,
        },
        fault: check.reason,
      };
};

const startOf = (
  database: DatabaseSync,
  context: EventsReadContext,
  parameters: EventsReadParameters,
): Start => {
  const { since } = parameters;
  if (since === undefined) return {};
  if (since.startsWith(EVENT_CURSOR_PREFIX))
    return cursorStart(context, since, filterDigest(filterOf(parameters)));
  if (since.startsWith("event_")) {
    const seq = sequenceOfId(database, since);
    return seq === undefined ? { fault: "invalid" } : { after: seq };
  }
  return { after: BigInt(since) };
};

const statementOf = (database: DatabaseSync) => {
  const statement = database.prepare(pageSql);
  statement.setReadBigInts(true);
  return statement;
};

/**
 * Each kind a read matches, with the one payload version it serves: the
 * registered one. A row journaled at an older version, such as a teardown
 * whose payload held free text, is never read, nor is a kind the registry
 * does not know.
 */
const registeredVersions = (kinds: readonly string[]) =>
  Object.fromEntries(
    kinds.flatMap((kind) => {
      const version = findEventKind(kind)?.version;
      return version === undefined ? [] : [[kind, version]];
    }),
  );

const rowsAfter = (
  database: DatabaseSync,
  input: {
    readonly after: bigint;
    readonly filter: CursorFilter;
    readonly kinds: readonly string[];
    readonly limit: number;
    readonly window: bigint;
  },
) => {
  const { subject } = input.filter;
  return statementOf(database).all(
    input.after,
    input.window,
    JSON.stringify(registeredVersions(input.kinds)),
    subject?.type ?? "",
    subject?.type ?? "",
    subject?.id ?? "",
    input.limit,
  );
};

const eventOf = (row: typeof eventRowSchema.Type, nodeId: string) =>
  eventEnvelopeSchema.parse({
    ...(row.commandId === null ? {} : { command: row.commandId }),
    id: row.eventId,
    kind: row.eventType,
    node: nodeId,
    payload: decodeJson(row.payloadJson),
    schemaVersion: "maia.event.v2",
    seq: row.globalSequence.toString(),
    source: row.source,
    subject: {
      id: row.aggregateId,
      seq: row.aggregateSequence.toString(),
      type: row.aggregateType,
    },
    ts: new Date(Number(row.tsMs)).toISOString(),
    v: Number(row.schemaVersion),
  });

/** The kinds a read matches: the visible ones, narrowed by the request's own list. */
const matchingKinds = (
  context: EventsReadContext,
  requested: readonly string[] | undefined,
): readonly string[] =>
  [...context.visibleKinds].filter(
    (kind) => requested === undefined || requested.includes(kind),
  );

type Journal = {
  readonly epoch: string;
  readonly head: bigint;
  readonly nodeId: string;
  readonly oldest: bigint;
};
type ResetReason =
  "cursor_expired" | "epoch_changed" | "position_ahead" | "position_pruned";

const resetReason = (
  start: Start,
  journal: Journal,
): ResetReason | undefined => {
  if ("fault" in start) return "cursor_expired";
  const claims = "claims" in start ? start.claims : undefined;
  if (
    claims !== undefined &&
    (claims.epoch !== journal.epoch || claims.node !== journal.nodeId)
  )
    return "epoch_changed";
  if (start.after === undefined) return undefined;
  if (start.after > journal.head) return "position_ahead";
  return start.after + 1n < journal.oldest ? "position_pruned" : undefined;
};

/** Mints cursors for one read: the same Node, epoch and filter at any position. */
const cursorFactory =
  (context: EventsReadContext, filter: CursorFilter, journal: Journal) =>
  (seq: bigint): string =>
    mintCursor(context.key, {
      epoch: journal.epoch,
      expiresAt: new Date(
        Date.parse(context.now) + CURSOR_LIFETIME_MS,
      ).toISOString(),
      filterDigest: filterDigest(filter),
      node: journal.nodeId,
      seq: seq.toString(),
    });

/**
 * Room kept in a page for what surrounds the events: the positions, the next
 * cursor and the JSON punctuation.
 */
const PAGE_ENVELOPE_BYTES = 1024;

/**
 * The events that fit the page's byte budget, and whether the budget cut it
 * short. The budget counts each event's JSON and its separator against the
 * serialized result. The first event always stays: append caps a payload at
 * 64 KiB, far under the budget, so one event never overflows a page.
 */
const takeEvents = (
  rows: readonly Record<string, unknown>[],
  nodeId: string,
) => {
  const sized = rows
    .filter((row) => row.eventId !== null)
    .map((row) => eventOf(decodeEventRow(row), nodeId))
    .map((event) => ({
      bytes: Buffer.byteLength(JSON.stringify(event)) + 1,
      event,
    }));
  const budget = MAX_EVENTS_READ_PAGE_BYTES - PAGE_ENVELOPE_BYTES;
  const fit = sized.reduce(
    (state, { bytes }, index) => {
      const total = state.total + bytes;
      if (state.closed || (index > 0 && total > budget))
        return { ...state, closed: true };
      return { closed: false, count: index + 1, total };
    },
    { closed: false, count: 0, total: 0 },
  );
  const kept = sized.slice(0, fit.count);
  return {
    cut: kept.length < sized.length,
    events: kept.map(({ event }) => event),
  };
};

const journalOf = (rows: readonly Record<string, unknown>[]): Journal => {
  const header = decodeHeader(rows[0]);
  return {
    epoch: header.epoch,
    head: header.head,
    nodeId: header.nodeId,
    oldest: header.oldest ?? header.head + 1n,
  };
};

type Answer = {
  readonly context: EventsReadContext;
  /** The last sequence the read examined, or the head when it skipped the scan. */
  readonly examined: (journal: Journal) => bigint;
  readonly filter: CursorFilter;
  readonly journal: Journal;
  readonly limit: number;
  readonly rows: readonly Record<string, unknown>[];
  readonly start: Start;
};

const positionOf = (journal: Journal) =>
  ({
    head: journal.head.toString(),
    method: "events.read",
    oldest: journal.oldest.toString(),
  }) as const;

/** What a read answered, whether its cursor reached the journal head, and the sequence it read after: for a reset, the one an expired cursor held, when it fits. */
export type EventsPage = {
  readonly after?: bigint;
  readonly caughtUp: boolean;
  readonly result: EventsReadResult;
};

/**
 * The position an expired cursor held, when it still fits this journal: the
 * same Node and epoch, and not past the head. The read still resets; a
 * caller that tracks its own progress can trust this position.
 */
const expiredPosition = (
  start: Start,
  journal: Journal,
): bigint | undefined => {
  const held = "expired" in start ? start.expired : undefined;
  return held?.epoch === journal.epoch &&
    held.node === journal.nodeId &&
    held.after <= journal.head
    ? held.after
    : undefined;
};

const resetPage = ({
  cursorAt,
  journal,
  position,
  reason,
  start,
}: {
  readonly cursorAt: (seq: bigint) => string;
  readonly journal: Journal;
  readonly position: ReturnType<typeof positionOf>;
  readonly reason: NonNullable<ReturnType<typeof resetReason>>;
  readonly start: Start;
}): EventsPage => {
  const after = expiredPosition(start, journal);
  return {
    ...(after === undefined ? {} : { after }),
    caughtUp: false,
    result: {
      ...position,
      next: cursorAt(journal.oldest - 1n),
      reason,
      status: "cursor_reset_required",
    },
  };
};

/** A reset when the cursor does not fit the journal, else the page. */
const answer = ({
  context,
  examined,
  filter,
  journal,
  limit,
  rows,
  start,
}: Answer): EventsPage => {
  const cursorAt = cursorFactory(context, filter, journal);
  const position = positionOf(journal);
  const reason = resetReason(start, journal);
  if (reason !== undefined)
    return resetPage({ cursorAt, journal, position, reason, start });
  const { cut, events } = takeEvents(rows, journal.nodeId);
  // A page that is not full has met every matching event up to the range read.
  const last = events.at(-1);
  const resumeAt =
    last === undefined || (!cut && events.length < limit)
      ? examined(journal)
      : BigInt(last.seq);
  return {
    after: start.after ?? 0n,
    caughtUp: resumeAt >= journal.head,
    result: { ...position, events, next: cursorAt(resumeAt), status: "ok" },
  };
};

/**
 * The range one read scans. With no kind to match, or a reset, nothing is
 * scanned and the read has met everything up to the head.
 */
const scanOf = (start: Start, kinds: readonly string[]) => {
  const after = start.after ?? 0n;
  const scans = kinds.length > 0 && !("fault" in start);
  const window = scans ? SCAN_WINDOW : 0n;
  return {
    after,
    // The window counts from the later of the start and the oldest event.
    examined: (journal: Journal): bigint => {
      const from = after > journal.oldest - 1n ? after : journal.oldest - 1n;
      return scans && from + window < journal.head
        ? from + window
        : journal.head;
    },
    kinds,
    window,
  };
};

const answerFrom = ({
  context,
  database,
  parameters,
  start,
}: {
  readonly context: EventsReadContext;
  readonly database: DatabaseSync;
  readonly parameters: EventsReadParameters;
  readonly start: Start;
}): EventsPage => {
  const filter = filterOf(parameters);
  const limit = parameters.limit ?? MAX_EVENTS_READ_LIMIT;
  const scan = scanOf(start, matchingKinds(context, parameters.kinds));
  const rows = rowsAfter(database, {
    ...scan,
    filter,
    limit: scan.window > 0n ? limit : 0,
  });
  return answer({
    context,
    examined: scan.examined,
    filter,
    journal: journalOf(rows),
    limit,
    rows,
    start,
  });
};

/**
 * Reads one page of the journal after a cursor, an event ID or a sequence.
 * The cursor holds a position and a filter, never authority: the kinds shown
 * come from `context` on every call. A cursor that does not fit the journal
 * (another Node or epoch, a pruned or future position, an expired cursor)
 * returns a reset with a cursor before the oldest event. A cursor that is not
 * this Node's, or not for this filter, is invalid.
 */
export const readEventsPage = (
  database: DatabaseSync,
  context: EventsReadContext,
  parameters: EventsReadParameters,
): EventsPage => {
  const start = startOf(database, context, parameters);
  if ("fault" in start && start.fault === "invalid")
    return {
      caughtUp: false,
      result: { method: "events.read", status: "invalid_cursor" },
    };
  return answerFrom({ context, database, parameters, start });
};

export const readEvents = (
  database: DatabaseSync,
  context: EventsReadContext,
  parameters: EventsReadParameters,
): EventsReadResult => readEventsPage(database, context, parameters).result;

/** The journal's Node ID, which every event envelope carries. */
export const readJournalNodeId = (database: DatabaseSync): string => {
  const row = database
    .prepare("SELECT node_id AS nodeId FROM event_journal_meta")
    .get();
  return typeof row?.nodeId === "string" ? row.nodeId : "";
};

const marksFor = (kinds: readonly string[]): string =>
  kinds.map(() => "?").join(", ");

/** An identity and the kind of its latest event in a range. */
export type LatestKind = { readonly id: string; readonly kind: string };

/**
 * Each identity's latest event of the given kinds after `after` and up to
 * `through`, both bounds sequences and `through` included. Hooks fold their
 * notes of running Sessions forward with it.
 */
export const latestKindsIn = (
  database: DatabaseSync,
  input: {
    readonly after: bigint;
    readonly kinds: readonly string[];
    readonly through: bigint;
  },
): LatestKind[] => {
  // SQLite takes a bare column from the row that holds MAX().
  const statement = database.prepare(
    `SELECT aggregate_id AS id, event_type AS kind, MAX(global_sequence)
     FROM domain_events
     WHERE event_type IN (${marksFor(input.kinds)})
       AND global_sequence > ? AND global_sequence <= ?
     GROUP BY aggregate_id ORDER BY aggregate_id`,
  );
  statement.setReadBigInts(true);
  return statement
    .all(...input.kinds, input.after, input.through)
    .map((row) => ({ id: String(row.id), kind: String(row.kind) }));
};

/**
 * Where a cursor this key signed for the filter stands, expired or not,
 * while it fits the journal: the same Node and epoch, and not past the
 * head. Nothing otherwise.
 */
export const cursorPosition = (
  database: DatabaseSync,
  input: {
    readonly filter: CursorFilter;
    readonly key: Buffer;
    readonly token: string;
  },
): bigint | undefined => {
  const claims = authenticClaims(
    input.key,
    input.token,
    filterDigest(input.filter),
  );
  if (claims === undefined) return undefined;
  const statement = database.prepare(
    `SELECT epoch, node_id AS nodeId, COALESCE(
       (SELECT seq FROM sqlite_sequence WHERE name = 'domain_events'), 0) AS head
     FROM event_journal_meta`,
  );
  statement.setReadBigInts(true);
  const journal = statement.get();
  const after = BigInt(claims.seq);
  return claims.epoch === journal?.epoch &&
    claims.node === journal.nodeId &&
    typeof journal.head === "bigint" &&
    after <= journal.head
    ? after
    : undefined;
};

/** The last journal sequence the Node's set of running Sessions accounts for. */
export const runningSessionsMark = (database: DatabaseSync): bigint => {
  const select = database.prepare(
    "SELECT running_through AS through FROM event_journal_meta",
  );
  select.setReadBigInts(true);
  const { through } = select.get() ?? {};
  return typeof through === "bigint" ? through : 0n;
};

/** The Sessions the journal left running at the set's mark. */
export const listRunningSessions = (database: DatabaseSync): string[] =>
  database
    .prepare(
      "SELECT session_id AS id FROM journal_running_sessions ORDER BY session_id",
    )
    .all()
    .map((row) => String(row.id));

/**
 * Moves the Node's set of running Sessions forward through `through`: each
 * Session's latest event of `kinds` after the mark adds it when that kind is
 * one of `starts`, and removes it otherwise. A prune runs it before each
 * delete, so the set keeps a Session whose start the delete takes.
 */
export const foldRunningSessions = (
  database: DatabaseSync,
  input: {
    readonly kinds: readonly string[];
    readonly starts: ReadonlySet<string>;
    readonly through: bigint;
  },
): void => {
  const mark = runningSessionsMark(database);
  if (mark >= input.through) return;
  const insert = database.prepare(
    "INSERT OR IGNORE INTO journal_running_sessions(session_id) VALUES (?)",
  );
  const remove = database.prepare(
    "DELETE FROM journal_running_sessions WHERE session_id = ?",
  );
  latestKindsIn(database, {
    after: mark,
    kinds: input.kinds,
    through: input.through,
  }).forEach(({ id, kind }) => {
    (input.starts.has(kind) ? insert : remove).run(id);
  });
  database
    .prepare("UPDATE event_journal_meta SET running_through = ?")
    .run(input.through);
};
