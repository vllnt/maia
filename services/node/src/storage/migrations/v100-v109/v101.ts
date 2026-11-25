/**
 * A delegated child (A7). `session_delegations` links an executor Session to
 * the parent whose caller spawned it, when that parent may live on another
 * Node, so `parent_session_id` has no foreign key: this Node cannot hold it.
 * The row keeps the grant ceiling the Node admitted the child under, as
 * evidence of why the child may hold the host authority and permission mode it
 * holds. A Session has this link, a spawn or a lineage parent, never two, and
 * the row never changes.
 */
export const migrationOneHundredOneSql = `
CREATE TABLE session_delegations (
  child_session_id TEXT PRIMARY KEY NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT,
  parent_session_id TEXT NOT NULL CHECK (length(parent_session_id) > 0),
  bound_host_authority INTEGER NOT NULL CHECK (bound_host_authority IN (0, 1)),
  bound_permission_mode TEXT CHECK (bound_permission_mode IS NULL OR length(bound_permission_mode) > 0),
  created_at TEXT NOT NULL,
  CHECK (child_session_id <> parent_session_id),
  CHECK (bound_permission_mode IS NULL OR bound_host_authority = 1)
) STRICT;
CREATE INDEX session_delegations_parent ON session_delegations(parent_session_id);
CREATE TRIGGER session_delegations_immutable BEFORE UPDATE ON session_delegations
BEGIN SELECT RAISE(ABORT, 'A Session delegation is immutable'); END;
`;
