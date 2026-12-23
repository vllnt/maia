/**
 * Goal-drift states (DRIFT, D-353). A row is a state the Node raised on a
 * Session and that still holds: one per Session and kind, so a restart or a
 * replay raises nothing twice. `holder_id` names the Session whose goal the
 * rule watched. The Node deletes the row when the state settles.
 */
export const migrationOneHundredNineSql = `
CREATE TABLE session_drift_states (
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('drift', 'stall', 'waiting')),
  rule TEXT NOT NULL CHECK (rule IN ('D1', 'S1', 'W1')),
  holder_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  raised_at TEXT NOT NULL,
  PRIMARY KEY (session_id, kind)
) STRICT, WITHOUT ROWID;
`;
