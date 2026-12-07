/**
 * Usage per turn (WORKBENCH U1). A completed turn keeps the executor that
 * ran it, the account it ran on and the model that answered, and its cost,
 * so a usage read can sum turns by harness, account and model. Claude
 * reports a running total for its native session, so a turn keeps that total
 * too, and its own cost is the rise since the Session's last total. Turns from before this version, and turns of an executor that
 * reports none of these, keep them null. The index finds a state's turns by
 * when they last changed: for a completed turn, its completion time.
 */
export const migrationOneHundredFortyThreeSql = `
ALTER TABLE session_turns ADD COLUMN harness TEXT CHECK (
  harness IS NULL OR length(harness) BETWEEN 1 AND 63
);
ALTER TABLE session_turns ADD COLUMN connection_id TEXT CHECK (
  connection_id IS NULL OR length(connection_id) BETWEEN 1 AND 128
);
ALTER TABLE session_turns ADD COLUMN model TEXT CHECK (
  model IS NULL OR length(model) BETWEEN 1 AND 256
);
ALTER TABLE session_turns ADD COLUMN reported_cost_usd REAL CHECK (
  reported_cost_usd IS NULL OR reported_cost_usd >= 0
);
ALTER TABLE session_turns ADD COLUMN reported_session_cost_usd REAL CHECK (
  reported_session_cost_usd IS NULL OR reported_session_cost_usd >= 0
);
CREATE INDEX session_turns_state_updated
  ON session_turns(state, updated_at);
`;
