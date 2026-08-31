export const migrationFifteenSql = `
CREATE TABLE execution_instances (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  instance_id TEXT UNIQUE NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id)
    ON DELETE RESTRICT,
  checkout_id TEXT NOT NULL REFERENCES workspace_checkouts(checkout_id)
    ON DELETE RESTRICT,
  root_path TEXT NOT NULL CHECK (length(root_path) BETWEEN 1 AND 4096),
  profile_id TEXT NOT NULL REFERENCES execution_profiles(profile_id)
    ON DELETE RESTRICT,
  provider_id TEXT NOT NULL REFERENCES execution_provider_descriptors(provider_id)
    ON DELETE RESTRICT,
  state TEXT NOT NULL CHECK (state = 'folder-bound'),
  unavailable_reason TEXT NOT NULL CHECK (
    unavailable_reason = 'registered_workspace_folder'
  ),
  revision INTEGER NOT NULL CHECK (revision = 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (workspace_id)
) STRICT;

CREATE INDEX execution_instances_workspace_sequence
ON execution_instances (workspace_id, sequence);
`;
