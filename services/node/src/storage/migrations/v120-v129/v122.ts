/** The Session's parent-wake opt-in, which current Session readers and writers need. */
export const sessionWakeOnChildSettleColumnSql = `ALTER TABLE sessions ADD COLUMN wake_on_child_settle INTEGER NOT NULL DEFAULT 0
  CHECK (wake_on_child_settle IN (0, 1));`;

/**
 * Parent wakes (SELF-3). A Session created with `wakeOnChildSettle` keeps
 * `wake_on_child_settle = 1`. Each turn of one of its children that ends
 * leaves one row here, written in the transaction that ends the turn:
 * `pending` until the Node queues the wake turn on the parent, `delivered`
 * with that turn, `capped` when the parent already had its most wakes
 * waiting, or `refused` with the code the parent's turn queue gave. The
 * child turn is the key, so a turn wakes its parent at most once.
 */
export const migrationOneHundredTwentyTwoSql = `
${sessionWakeOnChildSettleColumnSql}
CREATE TABLE session_child_wakes (
  child_turn_id TEXT PRIMARY KEY NOT NULL
    REFERENCES session_turns(turn_id) ON DELETE RESTRICT,
  child_session_id TEXT NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT,
  parent_session_id TEXT NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT,
  turn_state TEXT NOT NULL CHECK (turn_state IN (
    'completed', 'failed', 'interrupted', 'outcome-unknown'
  )),
  outcome TEXT NOT NULL CHECK (outcome IN (
    'pending', 'delivered', 'capped', 'refused'
  )),
  wake_turn_id TEXT UNIQUE REFERENCES session_turns(turn_id) ON DELETE RESTRICT,
  refusal_code TEXT CHECK (
    refusal_code IS NULL OR length(refusal_code) BETWEEN 1 AND 64
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (child_session_id <> parent_session_id),
  CHECK ((outcome = 'delivered') = (wake_turn_id IS NOT NULL)),
  CHECK ((outcome = 'refused') = (refusal_code IS NOT NULL))
) STRICT;
CREATE INDEX session_child_wakes_parent
  ON session_child_wakes(parent_session_id, outcome);
CREATE INDEX session_child_wakes_pending
  ON session_child_wakes(outcome) WHERE outcome = 'pending';
`;
