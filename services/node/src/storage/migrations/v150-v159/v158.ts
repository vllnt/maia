/**
 * The latest wall-clock time the integration authorization store has seen,
 * in one row. A command whose input the store accepted raises it before its
 * own transaction, so it holds even when the store then refuses that
 * command. After the clock steps back, an expired plan or permit stays
 * expired and new work waits until the clock passes this time. A store
 * upgraded from an earlier version starts from the latest time any of its
 * plans, permits, authorization revisions or command replays recorded.
 * A forward migration, like every other: no step removes the table.
 */
export const migrationOneHundredFiftyEightSql = `
CREATE TABLE integration_authorization_clock (
  singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
  high_water_ms INTEGER NOT NULL CHECK (high_water_ms >= 0)
) STRICT, WITHOUT ROWID;
INSERT INTO integration_authorization_clock (singleton, high_water_ms)
SELECT 1, max(0, coalesce(max(recorded_ms), 0)) FROM (
  SELECT max(created_at_ms) AS recorded_ms FROM integration_authorization_plans
  UNION ALL
  SELECT max(max(issued_at_ms, coalesce(dispatching_at_ms, 0),
    coalesce(started_at_ms, 0), coalesce(terminal_at_ms, 0)))
  FROM integration_authorization_permits
  UNION ALL
  SELECT max(max(
    coalesce(CAST(round(unixepoch(created_at, 'subsec') * 1000) AS INTEGER), 0),
    coalesce(CAST(round(unixepoch(updated_at, 'subsec') * 1000) AS INTEGER), 0),
    coalesce(CAST(round(unixepoch(revocation_started_at, 'subsec') * 1000) AS INTEGER), 0),
    coalesce(CAST(round(unixepoch(terminalized_at, 'subsec') * 1000) AS INTEGER), 0),
    coalesce(CAST(round(unixepoch(cleanup_unknown_at, 'subsec') * 1000) AS INTEGER), 0)))
  FROM integration_authorization_revisions
  UNION ALL
  SELECT max(CAST(round(unixepoch(created_at, 'subsec') * 1000) AS INTEGER))
  FROM integration_authorization_command_replays
);
`;
