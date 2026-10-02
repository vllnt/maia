export const migrationSixteenSql = `
ALTER TABLE execution_instances RENAME TO execution_instances_v15;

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
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (workspace_id)
) STRICT;

INSERT INTO execution_instances(
  sequence, instance_id, workspace_id, checkout_id, root_path, profile_id,
  provider_id, state, unavailable_reason, revision, created_at, updated_at
)
SELECT
  sequence, instance_id, workspace_id, checkout_id, root_path, profile_id,
  provider_id, state, unavailable_reason, revision, created_at, updated_at
FROM execution_instances_v15;

DROP TABLE execution_instances_v15;

CREATE INDEX execution_instances_workspace_sequence
ON execution_instances (workspace_id, sequence);

INSERT OR IGNORE INTO aggregate_revisions(
  aggregate_type, aggregate_id, revision
)
SELECT 'execution_instance', instance_id, revision FROM execution_instances;

CREATE TABLE execution_command_operations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT UNIQUE NOT NULL,
  instance_id TEXT NOT NULL REFERENCES execution_instances(instance_id)
    ON DELETE RESTRICT,
  command_id TEXT UNIQUE NOT NULL REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  executable TEXT NOT NULL CHECK (length(executable) BETWEEN 1 AND 4096),
  arguments_json TEXT NOT NULL CHECK (
    json_valid(arguments_json) AND json_type(arguments_json) = 'array' AND
    length(arguments_json) BETWEEN 2 AND 131072
  ),
  state TEXT NOT NULL CHECK (
    state IN ('prepared', 'running', 'succeeded', 'failed', 'outcome_unknown')
  ),
  cleanup_state TEXT NOT NULL CHECK (
    cleanup_state IN ('pending', 'clean', 'unknown')
  ),
  exit_code INTEGER,
  exit_signal TEXT CHECK (
    exit_signal IS NULL OR length(exit_signal) BETWEEN 1 AND 64
  ),
  stdout_base64 TEXT,
  stderr_base64 TEXT,
  instance_revision INTEGER NOT NULL CHECK (instance_revision >= 2),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (state IN ('prepared', 'running') AND cleanup_state = 'pending' AND
      exit_code IS NULL AND exit_signal IS NULL AND stdout_base64 IS NULL AND
      stderr_base64 IS NULL) OR
    (state IN ('succeeded', 'failed') AND cleanup_state = 'clean' AND
      stdout_base64 IS NOT NULL AND stderr_base64 IS NOT NULL) OR
    (state = 'outcome_unknown' AND cleanup_state = 'unknown' AND
      exit_code IS NULL AND exit_signal IS NULL AND stdout_base64 IS NULL AND
      stderr_base64 IS NULL)
  )
) STRICT;

CREATE INDEX execution_command_operations_instance_sequence
ON execution_command_operations (instance_id, sequence);

CREATE INDEX execution_command_operations_state_sequence
ON execution_command_operations (state, sequence);

CREATE UNIQUE INDEX execution_command_operations_one_active
ON execution_command_operations (instance_id)
WHERE state IN ('prepared', 'running');
`;
