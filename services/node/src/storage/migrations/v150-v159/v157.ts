/**
 * Two worktrees Maia still owns never share a folder identity, but a
 * worktree whose folder Maia no longer holds gives that identity back. A
 * removed, missing or moved worktree keeps its row as the record of what
 * Maia created. Its folder no longer exists or no longer sits where Maia
 * put it, so the file system may give the same device and inode to the
 * next worktree. Version 21
 * made the root and Git-directory identities unique over every row, so
 * creating that next worktree failed. They are now unique among ready and
 * removing worktrees alone.
 */
export const migrationOneHundredFiftySevenSql = `
CREATE TABLE execution_worktree_identities_v157 (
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
  updated_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

INSERT INTO execution_worktree_identities_v157(
  checkout_id, workspace_id, repository_id, instance_id, root_path,
  root_path_key, root_device, root_inode, git_directory, git_directory_key,
  git_directory_device, git_directory_inode, git_common_directory,
  git_common_device, git_common_inode, branch, base_revision, head_revision,
  dirty, ownership_kind, lifecycle_state, revision, observed_at, created_at,
  updated_at
)
SELECT
  checkout_id, workspace_id, repository_id, instance_id, root_path,
  root_path_key, root_device, root_inode, git_directory, git_directory_key,
  git_directory_device, git_directory_inode, git_common_directory,
  git_common_device, git_common_inode, branch, base_revision, head_revision,
  dirty, ownership_kind, lifecycle_state, revision, observed_at, created_at,
  updated_at
FROM execution_worktree_identities;

DROP TABLE execution_worktree_identities;
ALTER TABLE execution_worktree_identities_v157
  RENAME TO execution_worktree_identities;

CREATE INDEX execution_worktree_identities_repository
ON execution_worktree_identities(repository_id, workspace_id);

CREATE UNIQUE INDEX execution_worktree_identities_live_root
ON execution_worktree_identities(root_device, root_inode)
WHERE lifecycle_state IN ('ready', 'removing');

CREATE UNIQUE INDEX execution_worktree_identities_live_git_directory
ON execution_worktree_identities(git_directory_device, git_directory_inode)
WHERE lifecycle_state IN ('ready', 'removing');
`;
