/** 9999-12-31T23:59:59.999Z, the latest time the store accepts. */
const LATEST_TIME_MS = 253_402_300_799_999;

/**
 * A stored text time in milliseconds: 0 when absent or before the year 0
 * (written with a leading minus sign), and the latest time the store accepts
 * when SQLite cannot read it otherwise, as for a time after the year 9999,
 * so the seed keeps it rather than dropping it.
 */
const millisecondsOf = (column: string): string =>
  `CASE WHEN ${column} IS NULL OR ${column} LIKE '-%' THEN 0 ELSE coalesce(CAST(round(unixepoch(${column}, 'subsec') * 1000) AS INTEGER), ${String(LATEST_TIME_MS)}) END`;

/**
 * The latest wall-clock time the integration authorization store has seen,
 * in one row. A command raises it in its own transaction. After the clock
 * steps back, an expired plan or permit stays expired and new work waits
 * until the clock passes this time. A store upgraded from an earlier
 * version starts from the latest time any of its plans, permits,
 * authorization revisions or command replays recorded, at most the latest
 * time the store accepts.
 * A forward migration, like every other: no step removes the table.
 */
export const migrationOneHundredFiftyEightSql = `
CREATE TABLE integration_authorization_clock (
  singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
  high_water_ms INTEGER NOT NULL CHECK (high_water_ms >= 0)
) STRICT, WITHOUT ROWID;
INSERT INTO integration_authorization_clock (singleton, high_water_ms)
SELECT 1, min(${String(LATEST_TIME_MS)}, max(0, coalesce(max(recorded_ms), 0))) FROM (
  SELECT max(created_at_ms) AS recorded_ms FROM integration_authorization_plans
  UNION ALL
  SELECT max(max(issued_at_ms, coalesce(dispatching_at_ms, 0),
    coalesce(started_at_ms, 0), coalesce(terminal_at_ms, 0)))
  FROM integration_authorization_permits
  UNION ALL
  SELECT max(max(
    ${millisecondsOf("created_at")},
    ${millisecondsOf("updated_at")},
    ${millisecondsOf("revocation_started_at")},
    ${millisecondsOf("terminalized_at")},
    ${millisecondsOf("cleanup_unknown_at")}))
  FROM integration_authorization_revisions
  UNION ALL
  SELECT max(${millisecondsOf("created_at")})
  FROM integration_authorization_command_replays
);
`;
