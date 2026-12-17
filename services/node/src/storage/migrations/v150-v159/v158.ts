/**
 * The latest wall-clock time the integration authorization store has seen,
 * in one row. A command raises it before its own transaction, so it holds
 * even when the store refuses that command. After the clock steps back, an expired
 * plan or permit stays expired and new work waits until the clock passes
 * this time. A store upgraded from an earlier version starts from the
 * latest time its plans and permits recorded.
 */
export const migrationOneHundredFiftyEightSql = `
CREATE TABLE integration_authorization_clock (
  singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
  high_water_ms INTEGER NOT NULL CHECK (high_water_ms >= 0)
);
INSERT INTO integration_authorization_clock (singleton, high_water_ms)
SELECT 1, max(0, coalesce(max(recorded_ms), 0)) FROM (
  SELECT max(created_at_ms) AS recorded_ms FROM integration_authorization_plans
  UNION ALL
  SELECT max(max(issued_at_ms, coalesce(dispatching_at_ms, 0),
    coalesce(started_at_ms, 0), coalesce(terminal_at_ms, 0)))
  FROM integration_authorization_permits
);
`;
