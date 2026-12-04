/**
 * Wakes from children on other Nodes (row 15, amends D-236). A parent's Node
 * reads each linked child on another Node and records the wake its turn's
 * end, question or approval owes the parent, in the same rows as a local
 * child's. Such a child, its turn and its request live on the other Node, so
 * `session_child_wakes` keeps no foreign key to them; `child_node` names that
 * Node, and stays null for a child on this Node. `child_detail` holds what
 * that Node reported of the event, cut to a bound: the turn's result or the
 * request's text, since the parent's Session cannot read the other Node.
 * `wake_cursor` is the last event of each linked child the parent's Node
 * read.
 */
export const migrationOneHundredTwentyFiveSql = `
CREATE TABLE session_child_wakes_v125 (
  wake_key TEXT PRIMARY KEY NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('turn', 'question', 'approval')),
  child_turn_id TEXT,
  approval_id TEXT,
  child_session_id TEXT NOT NULL CHECK (length(child_session_id) > 0),
  child_node TEXT CHECK (child_node IS NULL OR (
    length(child_node) BETWEEN 1 AND 63
    AND child_node NOT GLOB '*[^a-z0-9-]*'
    AND child_node NOT GLOB '-*'
  )),
  child_detail TEXT CHECK (child_detail IS NULL OR (
    child_node IS NOT NULL AND length(CAST(child_detail AS BLOB)) <= 2048
  )),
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

INSERT INTO session_child_wakes_v125(wake_key, reason, child_turn_id,
  approval_id, child_session_id, parent_session_id, turn_state, outcome,
  batch_key, wake_turn_id, refusal_code, created_at, updated_at)
SELECT wake_key, reason, child_turn_id, approval_id, child_session_id,
  parent_session_id, turn_state, outcome, batch_key, wake_turn_id,
  refusal_code, created_at, updated_at
FROM session_child_wakes ORDER BY rowid;

DROP TABLE session_child_wakes;
ALTER TABLE session_child_wakes_v125 RENAME TO session_child_wakes;

CREATE INDEX session_child_wakes_parent
  ON session_child_wakes(parent_session_id, outcome);
CREATE INDEX session_child_wakes_pending
  ON session_child_wakes(outcome) WHERE outcome = 'pending';
CREATE INDEX session_child_wakes_batch
  ON session_child_wakes(batch_key) WHERE batch_key IS NOT NULL;

ALTER TABLE session_remote_children ADD COLUMN wake_cursor TEXT NOT NULL
  DEFAULT '0' CHECK (wake_cursor GLOB '[0-9]*' AND length(wake_cursor) BETWEEN 1 AND 20);
`;
