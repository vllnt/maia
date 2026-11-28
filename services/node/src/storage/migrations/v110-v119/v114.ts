/**
 * A silent running turn has its own rule (DRIFT, D-376). A goal-drift state
 * can now carry rule `S2`: a turn runs and no record arrives under the goal
 * for 60 minutes. SQLite cannot relax a table constraint, so this migration
 * rebuilds `session_drift_states` with the new rule and keeps every open row,
 * as v111 did for the inbox. The table has its primary key and no other
 * index.
 */
export const migrationOneHundredFourteenSql = `
CREATE TABLE session_drift_states_v114 (
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('drift', 'stall', 'waiting')),
  rule TEXT NOT NULL CHECK (rule IN ('D1', 'S1', 'S2', 'W1')),
  holder_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  raised_at TEXT NOT NULL,
  PRIMARY KEY (session_id, kind)
) STRICT, WITHOUT ROWID;

INSERT INTO session_drift_states_v114(session_id, kind, rule, holder_id, raised_at)
SELECT session_id, kind, rule, holder_id, raised_at FROM session_drift_states;

DROP TABLE session_drift_states;
ALTER TABLE session_drift_states_v114 RENAME TO session_drift_states;
`;
