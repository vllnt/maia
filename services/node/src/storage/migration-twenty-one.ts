export const migrationTwentyOneSql = `
ALTER TABLE execution_active_operations
RENAME TO execution_active_operations_v20;

CREATE TABLE execution_active_operations (
  instance_id TEXT PRIMARY KEY NOT NULL REFERENCES execution_instances(instance_id)
    ON DELETE RESTRICT,
  operation_kind TEXT NOT NULL CHECK (
    operation_kind IN ('command', 'file-read', 'worktree-checkpoint')
  ),
  operation_id TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

INSERT INTO execution_active_operations(
  instance_id, operation_kind, operation_id, created_at
)
SELECT instance_id, operation_kind, operation_id, created_at
FROM execution_active_operations_v20;

DROP TABLE execution_active_operations_v20;

INSERT INTO execution_profiles(
  profile_id, name, provider_id, built_in, revision
) VALUES (
  'execution_profile_local_worktree', 'Local worktree',
  'provider_local_host', 1, 1
);

INSERT INTO execution_placement_policy_profiles(
  policy_id, profile_id, ordinal
) VALUES (
  'placement_policy_local_default',
  'execution_profile_local_worktree', 1
);

CREATE UNIQUE INDEX workspace_checkouts_one_live_worktree_branch
ON workspace_checkouts(repository_id, branch)
WHERE checkout_mode = 'git-worktree'
  AND state IN ('provisioning', 'ready', 'removing');

CREATE TABLE execution_worktree_operations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT UNIQUE NOT NULL,
  command_id TEXT UNIQUE NOT NULL REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  operation_kind TEXT NOT NULL CHECK (
    operation_kind IN ('create', 'import', 'remove')
  ),
  workspace_id TEXT NOT NULL,
  workspace_revision INTEGER NOT NULL CHECK (workspace_revision >= 1),
  checkout_id TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  instance_id TEXT,
  project_id TEXT NOT NULL,
  planned_path TEXT NOT NULL CHECK (length(planned_path) BETWEEN 1 AND 4096),
  planned_path_key TEXT NOT NULL CHECK (
    length(planned_path_key) BETWEEN 1 AND 4096
  ),
  branch TEXT NOT NULL CHECK (length(branch) BETWEEN 1 AND 512),
  base_revision TEXT NOT NULL CHECK (
    length(base_revision) IN (40, 64) AND
    base_revision NOT GLOB '*[^0-9a-f]*'
  ),
  ownership_kind TEXT NOT NULL CHECK (
    ownership_kind IN ('imported', 'maia-created')
  ),
  expected_git_common_directory TEXT NOT NULL CHECK (
    length(expected_git_common_directory) BETWEEN 1 AND 4096
  ),
  expected_git_common_device TEXT NOT NULL,
  expected_git_common_inode TEXT NOT NULL,
  state TEXT NOT NULL CHECK (
    state IN (
      'prepared', 'dispatching', 'succeeded', 'failed',
      'outcome_unknown', 'cleanup_unknown'
    )
  ),
  cleanup_state TEXT NOT NULL CHECK (
    cleanup_state IN ('pending', 'clean', 'unknown')
  ),
  failure_reason TEXT CHECK (
    failure_reason IS NULL OR failure_reason IN (
      'branch_conflict', 'checkpoint_too_large', 'git_failed',
      'identity_changed', 'path_conflict', 'repository_changed',
      'worktree_active', 'worktree_dirty', 'worktree_missing',
      'worktree_moved'
    )
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (state IN ('prepared', 'dispatching') AND cleanup_state = 'pending'
      AND failure_reason IS NULL) OR
    (state = 'succeeded' AND cleanup_state = 'clean'
      AND failure_reason IS NULL) OR
    (state = 'failed' AND cleanup_state = 'clean'
      AND failure_reason IS NOT NULL) OR
    (state IN ('outcome_unknown', 'cleanup_unknown')
      AND cleanup_state = 'unknown' AND failure_reason IS NULL)
  )
) STRICT;

CREATE INDEX execution_worktree_operations_workspace_sequence
ON execution_worktree_operations(workspace_id, sequence);

CREATE INDEX execution_worktree_operations_state_sequence
ON execution_worktree_operations(state, sequence);

CREATE UNIQUE INDEX execution_worktree_operations_one_active_workspace
ON execution_worktree_operations(workspace_id)
WHERE state IN ('prepared', 'dispatching', 'outcome_unknown', 'cleanup_unknown');

CREATE UNIQUE INDEX execution_worktree_operations_one_active_path
ON execution_worktree_operations(planned_path_key)
WHERE state IN ('prepared', 'dispatching', 'outcome_unknown', 'cleanup_unknown');

CREATE TABLE execution_worktree_identities (
  checkout_id TEXT PRIMARY KEY NOT NULL REFERENCES workspace_checkouts(checkout_id)
    ON DELETE RESTRICT,
  workspace_id TEXT UNIQUE NOT NULL REFERENCES workspaces(workspace_id)
    ON DELETE RESTRICT,
  repository_id TEXT NOT NULL REFERENCES repositories(repository_id)
    ON DELETE RESTRICT,
  instance_id TEXT UNIQUE NOT NULL REFERENCES execution_instances(instance_id)
    ON DELETE RESTRICT,
  root_path TEXT UNIQUE NOT NULL CHECK (length(root_path) BETWEEN 1 AND 4096),
  root_path_key TEXT UNIQUE NOT NULL CHECK (
    length(root_path_key) BETWEEN 1 AND 4096
  ),
  root_device TEXT NOT NULL,
  root_inode TEXT NOT NULL,
  git_directory TEXT UNIQUE NOT NULL CHECK (
    length(git_directory) BETWEEN 1 AND 4096
  ),
  git_directory_key TEXT UNIQUE NOT NULL CHECK (
    length(git_directory_key) BETWEEN 1 AND 4096
  ),
  git_directory_device TEXT NOT NULL,
  git_directory_inode TEXT NOT NULL,
  git_common_directory TEXT NOT NULL CHECK (
    length(git_common_directory) BETWEEN 1 AND 4096
  ),
  git_common_device TEXT NOT NULL,
  git_common_inode TEXT NOT NULL,
  branch TEXT NOT NULL CHECK (length(branch) BETWEEN 1 AND 512),
  base_revision TEXT NOT NULL CHECK (
    length(base_revision) IN (40, 64) AND
    base_revision NOT GLOB '*[^0-9a-f]*'
  ),
  head_revision TEXT NOT NULL CHECK (
    length(head_revision) IN (40, 64) AND
    head_revision NOT GLOB '*[^0-9a-f]*'
  ),
  dirty INTEGER NOT NULL CHECK (dirty IN (0, 1)),
  ownership_kind TEXT NOT NULL CHECK (
    ownership_kind IN ('imported', 'maia-created')
  ),
  lifecycle_state TEXT NOT NULL CHECK (
    lifecycle_state IN ('ready', 'missing', 'moved', 'removing', 'removed')
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  observed_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (root_device, root_inode),
  UNIQUE (git_directory_device, git_directory_inode)
) STRICT, WITHOUT ROWID;

CREATE INDEX execution_worktree_identities_repository
ON execution_worktree_identities(repository_id, workspace_id);

CREATE TABLE execution_worktree_checkpoint_operations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT UNIQUE NOT NULL,
  command_id TEXT UNIQUE NOT NULL REFERENCES command_receipts(command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  instance_id TEXT NOT NULL,
  instance_revision INTEGER NOT NULL CHECK (instance_revision >= 1),
  workspace_id TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  checkpoint_id TEXT UNIQUE,
  state TEXT NOT NULL CHECK (
    state IN ('prepared', 'running', 'succeeded', 'failed', 'outcome_unknown')
  ),
  failure_reason TEXT CHECK (
    failure_reason IS NULL OR failure_reason IN (
      'checkpoint_too_large', 'identity_changed', 'worktree_dirty'
    )
  ),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (state IN ('prepared', 'running', 'outcome_unknown')
      AND checkpoint_id IS NULL AND failure_reason IS NULL) OR
    (state = 'succeeded' AND checkpoint_id IS NOT NULL
      AND failure_reason IS NULL) OR
    (state = 'failed' AND checkpoint_id IS NULL
      AND failure_reason IS NOT NULL)
  )
) STRICT;

CREATE INDEX execution_worktree_checkpoint_operations_instance_sequence
ON execution_worktree_checkpoint_operations(instance_id, sequence);

CREATE UNIQUE INDEX execution_worktree_checkpoint_operations_one_active
ON execution_worktree_checkpoint_operations(instance_id)
WHERE state IN ('prepared', 'running', 'outcome_unknown');

CREATE TABLE execution_worktree_checkpoints (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  checkpoint_id TEXT UNIQUE NOT NULL,
  operation_id TEXT UNIQUE NOT NULL REFERENCES execution_worktree_checkpoint_operations(operation_id)
    ON DELETE RESTRICT,
  instance_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  source_revision TEXT NOT NULL CHECK (
    length(source_revision) IN (40, 64) AND
    source_revision NOT GLOB '*[^0-9a-f]*'
  ),
  checkpoint_kind TEXT NOT NULL CHECK (checkpoint_kind = 'clean-git'),
  content_digest TEXT NOT NULL CHECK (
    length(content_digest) = 71 AND
    content_digest GLOB 'sha256:[0-9a-f]*'
  ),
  byte_length INTEGER NOT NULL CHECK (byte_length BETWEEN 0 AND 1048576),
  revision INTEGER NOT NULL CHECK (revision = 1),
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX execution_worktree_checkpoints_instance_sequence
ON execution_worktree_checkpoints(instance_id, sequence);
`;
