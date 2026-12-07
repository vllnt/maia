export const migrationThreeSql = `
ALTER TABLE command_receipts
ADD COLUMN actor_id TEXT NOT NULL DEFAULT '!maia:v3:unresolved!';

ALTER TABLE command_receipts
ADD COLUMN target_type TEXT NOT NULL DEFAULT '!maia:v3:unresolved!';

ALTER TABLE command_receipts
ADD COLUMN target_id TEXT NOT NULL DEFAULT '!maia:v3:unresolved!';

UPDATE command_receipts
SET actor_id = 'actor_local_user',
target_type = COALESCE(
  (SELECT aggregate_type FROM domain_events
   WHERE domain_events.command_id = command_receipts.command_id),
  target_type
),
target_id = COALESCE(
  (SELECT aggregate_id FROM domain_events
   WHERE domain_events.command_id = command_receipts.command_id),
  target_id
);

CREATE TABLE migration_three_identity_guard (
  invalid INTEGER NOT NULL CHECK (invalid = 0)
) STRICT;

INSERT INTO migration_three_identity_guard(invalid)
SELECT 1 FROM command_receipts
WHERE actor_id = '!maia:v3:unresolved!'
  OR target_type = '!maia:v3:unresolved!'
  OR target_id = '!maia:v3:unresolved!'
LIMIT 1;

DROP TABLE migration_three_identity_guard;

CREATE TRIGGER command_receipts_require_identity
BEFORE INSERT ON command_receipts
WHEN NEW.actor_id = '!maia:v3:unresolved!'
  OR NEW.target_type = '!maia:v3:unresolved!'
  OR NEW.target_id = '!maia:v3:unresolved!'
BEGIN
  SELECT RAISE(ABORT, 'command receipt identity is required');
END;

CREATE TABLE projects (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE repositories (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  repository_id TEXT UNIQUE NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  location_id TEXT UNIQUE NOT NULL,
  root_path TEXT NOT NULL,
  root_path_key TEXT UNIQUE NOT NULL,
  root_device TEXT NOT NULL,
  root_inode TEXT NOT NULL,
  git_common_directory TEXT NOT NULL,
  git_common_directory_key TEXT UNIQUE NOT NULL,
  git_common_device TEXT NOT NULL,
  git_common_inode TEXT NOT NULL,
  vcs TEXT NOT NULL CHECK (vcs = 'git'),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX repositories_project_sequence
ON repositories (project_id, sequence);

CREATE UNIQUE INDEX repositories_root_identity
ON repositories (root_device, root_inode);

CREATE UNIQUE INDEX repositories_git_common_identity
ON repositories (git_common_device, git_common_inode);

CREATE TABLE workspaces (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT UNIQUE NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('local-main', 'git-worktree')),
  state TEXT NOT NULL CHECK (state IN ('provisioning', 'ready', 'removing', 'failed')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX workspaces_project_sequence
ON workspaces (project_id, sequence);

CREATE TABLE workspace_checkouts (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  checkout_id TEXT UNIQUE NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  repository_id TEXT NOT NULL REFERENCES repositories(repository_id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('primary', 'attached')),
  location_id TEXT UNIQUE NOT NULL,
  path TEXT NOT NULL,
  path_key TEXT UNIQUE NOT NULL,
  checkout_mode TEXT NOT NULL CHECK (checkout_mode IN ('canonical', 'git-worktree')),
  branch TEXT NOT NULL,
  base_revision TEXT NOT NULL,
  head_revision TEXT NOT NULL,
  dirty INTEGER NOT NULL CHECK (dirty IN (0, 1)),
  ownership_kind TEXT NOT NULL CHECK (ownership_kind IN ('canonical', 'imported', 'maia-created')),
  cleanup_policy TEXT NOT NULL CHECK (cleanup_policy IN ('never', 'unregister-only', 'plan-required')),
  creation_receipt_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('provisioning', 'ready', 'removing', 'failed')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (ownership_kind = 'canonical' AND cleanup_policy = 'never' AND creation_receipt_id IS NULL) OR
    (ownership_kind = 'imported' AND cleanup_policy = 'unregister-only' AND creation_receipt_id IS NULL) OR
    (ownership_kind = 'maia-created' AND cleanup_policy = 'plan-required' AND creation_receipt_id IS NOT NULL)
  ),
  UNIQUE (workspace_id, repository_id)
) STRICT;

CREATE INDEX workspace_checkouts_workspace_sequence
ON workspace_checkouts (workspace_id, sequence);

CREATE UNIQUE INDEX workspace_checkouts_one_primary
ON workspace_checkouts (workspace_id) WHERE role = 'primary';

CREATE INDEX workspace_checkouts_repository
ON workspace_checkouts (repository_id, sequence);
`;
