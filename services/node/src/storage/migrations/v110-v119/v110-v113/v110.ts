/**
 * Children on other Nodes (D-SPAWN, D-236). The Node that holds a parent
 * records each child a client created for it on another Node: `linked`, or
 * `orphaned` from the instant that Node gave no reply to a cancel by the
 * fleet ask deadline. `observed_state` is the child's state as its own Node
 * last reported it, so no row reads as stopped without that Node's answer.
 * The child lives on another Node, so `child_session_id` has no foreign key.
 */
export const migrationOneHundredTenSql = `
CREATE TABLE session_remote_children (
  child_session_id TEXT PRIMARY KEY NOT NULL CHECK (length(child_session_id) > 0),
  parent_session_id TEXT NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT,
  node TEXT NOT NULL CHECK (
    length(node) BETWEEN 1 AND 63
    AND node NOT GLOB '*[^a-z0-9-]*'
    AND node NOT GLOB '-*'
  ),
  state TEXT NOT NULL CHECK (state IN ('linked', 'orphaned')),
  observed_state TEXT CHECK (observed_state IS NULL OR observed_state IN (
    'idle', 'starting', 'running', 'waiting-approval', 'interrupted',
    'recovering', 'stopping', 'stopped', 'failed'
  )),
  linked_at TEXT NOT NULL,
  orphaned_at TEXT,
  updated_at TEXT NOT NULL,
  CHECK (child_session_id <> parent_session_id),
  CHECK ((state = 'orphaned') = (orphaned_at IS NOT NULL))
) STRICT;
CREATE INDEX session_remote_children_parent
  ON session_remote_children(parent_session_id, linked_at);
`;
