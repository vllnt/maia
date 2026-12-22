export const migrationThirtyOneSql = `
CREATE TABLE session_agent_definitions (
  session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(session_id),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json) AND length(CAST(snapshot_json AS BLOB)) <= 65536)
) STRICT;
CREATE TRIGGER session_agent_definitions_no_replace
BEFORE INSERT ON session_agent_definitions
WHEN EXISTS (SELECT 1 FROM session_agent_definitions WHERE session_id = NEW.session_id)
BEGIN
  SELECT RAISE(ABORT, 'Session Agent definitions are immutable');
END;
CREATE TRIGGER session_agent_definitions_no_update
BEFORE UPDATE ON session_agent_definitions BEGIN
  SELECT RAISE(ABORT, 'Session Agent definitions are immutable');
END;
CREATE TRIGGER session_agent_definitions_no_delete
BEFORE DELETE ON session_agent_definitions BEGIN
  SELECT RAISE(ABORT, 'Session Agent definitions are immutable');
END;
`;
