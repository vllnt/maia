/**
 * Parent wakes for a child's question or approval (G3). A row is now keyed
 * by `wake_key`: the child turn for `reason = 'turn'`, the approval for
 * `question` and `approval`, so the same event wakes its parent at most once.
 * `coalesced` records an event whose child already has a wake waiting on the
 * same parent. `batch_key` names the one parent turn a set of pending wakes
 * goes out in; the Node sets it before it sends, so a retry sends the same
 * turn. SQLite cannot relax a table constraint, so this migration rebuilds
 * `session_child_wakes` and keeps every row as a `turn` wake in its order; a
 * pending row keeps its own batch, so the command a send before the upgrade
 * used is the one it retries with.
 */
export const migrationOneHundredTwentyThreeSql = `
CREATE TABLE session_child_wakes_v123 (
  wake_key TEXT PRIMARY KEY NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('turn', 'question', 'approval')),
  child_turn_id TEXT REFERENCES session_turns(turn_id) ON DELETE RESTRICT,
  approval_id TEXT
    REFERENCES session_approvals(approval_id) ON DELETE RESTRICT,
  child_session_id TEXT NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT,
  parent_session_id TEXT NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT,
  turn_state TEXT CHECK (turn_state IS NULL OR turn_state IN (
    'completed', 'failed', 'interrupted', 'outcome-unknown'
  )),
  outcome TEXT NOT NULL CHECK (outcome IN (
    'pending', 'delivered', 'capped', 'coalesced', 'refused'
  )),
  batch_key TEXT,
  wake_turn_id TEXT REFERENCES session_turns(turn_id) ON DELETE RESTRICT,
  refusal_code TEXT CHECK (
    refusal_code IS NULL OR length(refusal_code) BETWEEN 1 AND 64
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (child_session_id <> parent_session_id),
  CHECK ((reason = 'turn') = (child_turn_id IS NOT NULL)),
  CHECK ((reason = 'turn') = (turn_state IS NOT NULL)),
  CHECK ((reason = 'turn') = (approval_id IS NULL)),
  CHECK (wake_key = coalesce(child_turn_id, approval_id)),
  CHECK ((outcome = 'delivered') = (wake_turn_id IS NOT NULL)),
  CHECK ((outcome = 'refused') = (refusal_code IS NOT NULL)),
  CHECK (outcome IN ('pending', 'delivered', 'refused') OR batch_key IS NULL)
) STRICT;

INSERT INTO session_child_wakes_v123(wake_key, reason, child_turn_id,
  child_session_id, parent_session_id, turn_state, outcome, batch_key,
  wake_turn_id, refusal_code, created_at, updated_at)
SELECT child_turn_id, 'turn', child_turn_id, child_session_id,
  parent_session_id, turn_state, outcome,
  CASE WHEN outcome = 'capped' THEN NULL ELSE child_turn_id END,
  wake_turn_id, refusal_code, created_at, updated_at
FROM session_child_wakes ORDER BY rowid;

DROP TABLE session_child_wakes;
ALTER TABLE session_child_wakes_v123 RENAME TO session_child_wakes;

CREATE INDEX session_child_wakes_parent
  ON session_child_wakes(parent_session_id, outcome);
CREATE INDEX session_child_wakes_pending
  ON session_child_wakes(outcome) WHERE outcome = 'pending';
CREATE INDEX session_child_wakes_batch
  ON session_child_wakes(batch_key) WHERE batch_key IS NOT NULL;
`;
