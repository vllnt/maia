export const migrationFourSql = `
CREATE TABLE sessions (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT UNIQUE NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  workspace_revision INTEGER NOT NULL CHECK (workspace_revision >= 1),
  runtime TEXT NOT NULL CHECK (runtime = 'codex'),
  state TEXT NOT NULL CHECK (
    state IN (
      'idle', 'starting', 'running', 'waiting-approval', 'interrupted',
      'recovering', 'stopping', 'stopped', 'failed'
    )
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX sessions_workspace_sequence
ON sessions (workspace_id, sequence);
`;
