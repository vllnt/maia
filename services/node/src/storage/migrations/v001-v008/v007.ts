export const migrationSevenSql = `
CREATE TABLE terminals (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  terminal_id TEXT UNIQUE NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  workspace_revision INTEGER NOT NULL CHECK (workspace_revision >= 1),
  platform TEXT NOT NULL CHECK (platform IN ('darwin', 'linux', 'win32', 'other')),
  unavailability_code TEXT NOT NULL CHECK (
    unavailability_code IN (
      'platform_unsupported', 'terminal_containment_unsupported'
    )
  ),
  state TEXT NOT NULL CHECK (state = 'unavailable'),
  revision INTEGER NOT NULL CHECK (revision = 1),
  chunk_head INTEGER NOT NULL CHECK (chunk_head = 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (platform IN ('darwin', 'linux') AND
      unavailability_code = 'terminal_containment_unsupported') OR
    (platform IN ('win32', 'other') AND
      unavailability_code = 'platform_unsupported')
  )
) STRICT;

CREATE INDEX terminals_workspace_sequence
ON terminals (workspace_id, sequence);
`;
