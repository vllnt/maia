export const migrationThirtyFourSql = `
CREATE TABLE session_spawns (
  child_session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  parent_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE RESTRICT,
  harness TEXT NOT NULL CHECK (harness IN ('maia-agent', 'pi')),
  command_id TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (child_session_id <> parent_session_id)
) STRICT;
`;
