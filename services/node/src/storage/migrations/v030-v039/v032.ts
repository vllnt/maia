export const migrationThirtyTwoSql = `
CREATE TABLE session_agent_permission_previews (
  session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(session_id),
  command_id TEXT UNIQUE NOT NULL,
  actor_id TEXT NOT NULL,
  input_digest TEXT NOT NULL,
  proof_digest TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  scope_json TEXT NOT NULL CHECK (json_valid(scope_json) AND length(CAST(scope_json AS BLOB)) <= 8192)
) STRICT;
CREATE TABLE session_agent_permissions (
  session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(session_id),
  grant_json TEXT NOT NULL CHECK (json_valid(grant_json) AND length(CAST(grant_json AS BLOB)) <= 8192)
) STRICT;
CREATE TRIGGER session_agent_permissions_no_replace
BEFORE INSERT ON session_agent_permissions
WHEN EXISTS (SELECT 1 FROM session_agent_permissions WHERE session_id = NEW.session_id)
BEGIN SELECT RAISE(ABORT, 'Session Agent permission grants are immutable'); END;
CREATE TRIGGER session_agent_permissions_no_update
BEFORE UPDATE ON session_agent_permissions
BEGIN SELECT RAISE(ABORT, 'Session Agent permission grants are immutable'); END;
CREATE TRIGGER session_agent_permissions_no_delete
BEFORE DELETE ON session_agent_permissions
BEGIN SELECT RAISE(ABORT, 'Session Agent permission grants are immutable'); END;
`;
