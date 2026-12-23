/**
 * The pause marker (DRIFT, D-364). `paused_by` names the
 * `session.pause.confirm` command that paused the goal and its agents; that
 * confirmation alone sets it, and a person alone clears it. A goal paused with
 * `goal.transition` alone keeps it NULL and refuses nobody. A marker never
 * outlives the paused state.
 */
export const migrationOneHundredTwelveSql = `
ALTER TABLE session_goals ADD COLUMN paused_by TEXT
  CHECK (paused_by IS NULL OR (length(paused_by) > 0 AND state = 'paused'));
`;
