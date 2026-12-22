import { MAX_TERMINAL_GENERATION } from "@maiaos/protocol";

import { migrationNineSql } from "../../v009-v019/index.js";

const statements = migrationNineSql
  .trim()
  .split(/\n(?=CREATE )/u)
  .map((statement) => statement.trim());

/** Version nine's exact statement, so the recreated triggers match it. */
const versionNineStatement = (prefix: string): string => {
  const matches = statements.filter((statement) =>
    statement.startsWith(prefix),
  );
  const [match] = matches;
  if (matches.length !== 1 || match === undefined) {
    throw new TypeError(`The terminal output migration cannot find: ${prefix}`);
  }
  return match;
};

const eventTriggersSql = [
  "CREATE TRIGGER terminal_live_events_bound_insert\n",
  "CREATE TRIGGER terminal_live_events_advance_head\n",
  "CREATE TRIGGER terminal_live_events_immutable\n",
]
  .map(versionNineStatement)
  .join("\n\n");

const sessionAdmitSql = (): string => {
  const sql = versionNineStatement(
    "CREATE TRIGGER terminal_live_sessions_admit\n",
  );
  const search = " AND NEW.chunk_head = 0\n";
  if (sql.split(search).length !== 2) {
    throw new TypeError(`The terminal output migration cannot find: ${search}`);
  }
  return sql.replace(search, "\n");
};

/**
 * Terminal output never reaches SQLite (D-175): drop the stored chunks, their
 * output events (a digest and size per chunk) and the counters that existed
 * to account for them. Lifecycle, exit, cleanup, gap and controller events
 * stay. `secure_delete` zeroes the pages this drop frees; the runner then
 * rewrites the file while the marker exists, which also clears the pages
 * earlier evictions freed. `storage_scrub_pending` is that work's retry
 * marker: it exists until the rewrite and the backup scrub have both finished,
 * so a crash or failure between commit and rewrite repeats them at next start.
 */
export const migrationSixtySevenSql = `
PRAGMA secure_delete = ON;

CREATE TABLE terminal_live_events_rebuilt (
  terminal_id TEXT NOT NULL,
  event_cursor INTEGER NOT NULL CHECK (event_cursor >= 1),
  generation INTEGER NOT NULL CHECK (
    generation BETWEEN 1 AND ${String(MAX_TERMINAL_GENERATION)}
  ),
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'cleanup', 'exit', 'gap', 'controller-revoked', 'lifecycle-transition'
    )
  ),
  metadata_json TEXT NOT NULL CHECK (
    json_valid(metadata_json) AND length(CAST(metadata_json AS BLOB)) <= 65536
      AND instr(metadata_json, 'bytesBase64') = 0
  ),
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (terminal_id, event_cursor),
  FOREIGN KEY (terminal_id, generation)
    REFERENCES terminal_live_generations(terminal_id, generation) ON DELETE RESTRICT
) STRICT, WITHOUT ROWID;

INSERT INTO terminal_live_events_rebuilt(
  terminal_id, event_cursor, generation, event_type, metadata_json, recorded_at
)
SELECT terminal_id, event_cursor, generation, event_type, metadata_json,
  recorded_at
FROM terminal_live_events WHERE event_type <> 'output';

DROP TABLE terminal_live_events;
DROP TABLE terminal_live_chunks;
ALTER TABLE terminal_live_events_rebuilt RENAME TO terminal_live_events;

${eventTriggersSql}

DROP TRIGGER terminal_live_sessions_admit;
ALTER TABLE terminal_live_sessions DROP COLUMN chunk_head;
ALTER TABLE terminal_live_sessions DROP COLUMN retained_bytes;
ALTER TABLE terminal_live_sessions DROP COLUMN retained_lines;

${sessionAdmitSql()}

CREATE TABLE storage_scrub_pending (
  marker INTEGER PRIMARY KEY CHECK (marker = 1)
) STRICT;

PRAGMA secure_delete = OFF;
`;
