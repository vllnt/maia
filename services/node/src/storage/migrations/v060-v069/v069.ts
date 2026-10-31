import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const base32Digit = (value: string, shift: number): string =>
  `substr('${alphabet}', 1 + ((${value} >> ${String(shift)}) & 31), 1)`;
const digits = (value: string, count: number, skipFrom: number): string =>
  Array.from({ length: count }, (_, index) => {
    const shift = 5 * (count - 1 - index);
    return shift >= skipFrom ? "'0'" : base32Digit(value, shift);
  }).join(" || ");

/**
 * An event ID from a millisecond time and a sequence: 10 digits of time and
 * 16 of sequence, so the 80-bit random part carries the sequence in order.
 */
const eventIdSql = (time: string, sequence: string): string =>
  `'event_' || ${digits(time, 10, 64)} || ${digits(sequence, 16, 63)}`;

/** Milliseconds since the epoch; the check above guarantees the shape. */
const millisecondsSql = `CAST(strftime('%s', substr(recorded_at, 1, 19)) AS INTEGER) * 1000
  + CAST(substr(rtrim(substr(recorded_at, 21), 'Z') || '000', 1, 3) AS INTEGER)`;

const sequenceOf = (row: Record<string, unknown> | undefined): string =>
  String(row?.seq);

/**
 * A `recorded_at` the back-fill cannot read: not a UTC timestamp with up to
 * nine fraction digits, or not a real date (SQLite would move 02-31 to 03-03,
 * so the date and time must survive a round trip). Found in SQL, so a 64-bit sequence
 * and a large journal need no row loop.
 */
const unreadableRecordedAt = `
SELECT global_sequence AS seq FROM domain_events
WHERE NOT (
  recorded_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]*Z'
  AND strftime('%Y-%m-%dT%H:%M:%S', substr(recorded_at, 1, 19)) IS substr(recorded_at, 1, 19)
  AND substr(recorded_at, 12, 2) < '24'
  AND (
    length(recorded_at) = 20
    OR (
      substr(recorded_at, 20, 1) = '.'
      AND length(recorded_at) BETWEEN 22 AND 30
      AND substr(recorded_at, 21, length(recorded_at) - 21) NOT GLOB '*[^0-9]*'
    )
  )
)
ORDER BY global_sequence LIMIT 1`;

/**
 * Everything the rebuild must put back: the table's indexes, every view (a
 * view may read another view, so every one goes and return in their original
 * order) and every trigger on or mentioning the table.
 */
const dependentsSql = `
SELECT type, name, sql FROM sqlite_master
WHERE sql IS NOT NULL AND (
  (type = 'index' AND tbl_name = 'domain_events')
  OR type = 'view'
  OR (type = 'trigger' AND (tbl_name = 'domain_events' OR sql LIKE '%domain_events%'))
)
ORDER BY CASE type WHEN 'index' THEN 0 WHEN 'view' THEN 1 ELSE 2 END, rowid`;

const quoted = (name: unknown): string =>
  `"${String(name).replaceAll('"', '""')}"`;

/**
 * Runs the v069 SQL as SQLite's documented table rebuild: save every index,
 * view and trigger around `domain_events`, drop the views and
 * triggers, rebuild, recreate them all, and require an empty
 * `foreign_key_check`. A throw rolls the whole migration back. It refuses to
 * start when a `recorded_at` is unreadable and names the sequence.
 */
export const runEventJournalMigration = (
  database: DatabaseSync,
  sql: string,
): void => {
  const unreadable = database.prepare(unreadableRecordedAt);
  unreadable.setReadBigInts(true);
  const bad = unreadable.get();
  if (bad !== undefined) {
    throw makeNodeRuntimeError(
      "storage_failed",
      `The event journal row ${sequenceOf(bad)} has a recorded_at that is not a UTC timestamp; fix or remove it, then restart.`,
    );
  }
  const dependents = database.prepare(dependentsSql).all();
  dependents
    .filter(({ type }) => type !== "index")
    .forEach(({ name, type }) => {
      database.exec(`DROP ${String(type)} IF EXISTS ${quoted(name)}`);
    });
  database.exec(sql);
  dependents.forEach(({ sql: statement }) => {
    database.exec(String(statement));
  });
  if (database.prepare("PRAGMA foreign_key_check").get() !== undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The event journal rebuild left a broken foreign key.",
    );
  }
};

/**
 * The event core's journal (D-188, EV0b). `domain_events` gains a stable
 * event ID, a source, a schema version and a millisecond time, and its command
 * becomes optional. SQLite cannot drop NOT NULL in place, so the table is
 * rebuilt once, with its indexes, views and triggers put back, and every sequence
 * stays, which keeps stored cursors valid. Back-filled IDs carry the sequence as their random
 * part and a running high mark of the recorded time as their time, so they sort
 * strictly in sequence order even where a past clock stepped back.
 * `event_journal_meta` holds the journal epoch and the newest event ID at the
 * last prune; the pruner (EV0e) writes it, appends do not.
 */
export const migrationSixtyNineSql = `
CREATE TABLE event_journal_meta (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  epoch TEXT NOT NULL CHECK (length(epoch) = 32 AND epoch NOT GLOB '*[^a-f0-9]*'),
  last_event_id TEXT CHECK (last_event_id IS NULL OR length(last_event_id) = 32)
) STRICT;

CREATE TABLE domain_events_next (
  global_sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE CHECK (
    length(event_id) = 32 AND substr(event_id, 1, 6) = 'event_'
  ),
  source TEXT NOT NULL CHECK (length(source) BETWEEN 1 AND 64),
  event_type TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version BETWEEN 1 AND 65535),
  ts_ms INTEGER NOT NULL CHECK (ts_ms >= 0),
  recorded_at TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  aggregate_sequence INTEGER NOT NULL CHECK (aggregate_sequence > 0),
  command_id TEXT REFERENCES command_receipts(command_id),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  UNIQUE (aggregate_type, aggregate_id, aggregate_sequence)
) STRICT;

INSERT INTO domain_events_next(
  global_sequence, event_id, source, event_type, schema_version, ts_ms,
  recorded_at, aggregate_type, aggregate_id, aggregate_sequence, command_id,
  payload_json
)
SELECT global_sequence, ${eventIdSql("id_ms", "global_sequence")},
  CASE WHEN instr(event_type, '.') > 1
    THEN substr(event_type, 1, instr(event_type, '.') - 1) ELSE event_type END,
  event_type, 1, ts_ms,
  recorded_at, aggregate_type, aggregate_id, aggregate_sequence, command_id,
  payload_json
FROM (
  SELECT *, max(ts_ms) OVER (
    ORDER BY global_sequence ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
  ) AS id_ms
  FROM (SELECT domain_events.*, ${millisecondsSql} AS ts_ms FROM domain_events)
);

DELETE FROM sqlite_sequence WHERE name = 'domain_events_next';
INSERT INTO sqlite_sequence(name, seq)
SELECT 'domain_events_next', seq FROM sqlite_sequence WHERE name = 'domain_events';

DROP TABLE domain_events;
ALTER TABLE domain_events_next RENAME TO domain_events;

INSERT INTO event_journal_meta(singleton, epoch, last_event_id)
VALUES (
  1, lower(hex(randomblob(16))),
  (SELECT event_id FROM domain_events ORDER BY global_sequence DESC LIMIT 1)
);
`;
