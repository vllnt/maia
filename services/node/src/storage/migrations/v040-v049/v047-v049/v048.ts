/**
 * Coding Sessions. A vendor executor Session created with a base ref owns the
 * Maia-created worktree Workspace it runs in. The row records the base, the
 * files it copied in, the Project setup command as read at creation and its
 * one-time outcome, the
 * archive snapshot and the cleanup proof of the delayed removal; the branch
 * always stays.
 */
export const migrationFortyEightSql = `
CREATE TABLE session_worktrees (
  session_id TEXT PRIMARY KEY NOT NULL
    REFERENCES sessions(session_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  source_workspace_id TEXT NOT NULL
    REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  base_ref TEXT NOT NULL CHECK (length(base_ref) BETWEEN 1 AND 255),
  base_revision TEXT NOT NULL CHECK (
    length(base_revision) IN (40, 64) AND base_revision NOT GLOB '*[^a-f0-9]*'
  ),
  branch TEXT NOT NULL CHECK (
    length(branch) BETWEEN 6 AND 160 AND substr(branch, 1, 5) = 'maia/'
  ),
  copied_paths_json TEXT NOT NULL CHECK (
    json_valid(copied_paths_json) AND json_type(copied_paths_json) = 'array'
    AND length(copied_paths_json) <= 65536
  ),
  setup_command_json TEXT CHECK (
    setup_command_json IS NULL OR (
      json_valid(setup_command_json) AND json_type(setup_command_json) = 'array'
      AND length(setup_command_json) <= 65536
    )
  ),
  setup_state TEXT NOT NULL CHECK (
    setup_state IN ('none', 'pending', 'succeeded', 'failed')
  ),
  state TEXT NOT NULL CHECK (state IN ('active', 'archived', 'removed')),
  snapshot TEXT CHECK (snapshot IN ('clean', 'committed')),
  branch_revision TEXT CHECK (
    branch_revision IS NULL OR (
      length(branch_revision) IN (40, 64)
      AND branch_revision NOT GLOB '*[^a-f0-9]*'
    )
  ),
  prune_after TEXT,
  cleanup_operation_id TEXT CHECK (
    cleanup_operation_id IS NULL OR length(cleanup_operation_id) BETWEEN 1 AND 128
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((setup_command_json IS NULL) = (setup_state = 'none')),
  CHECK (
    (state = 'active' AND snapshot IS NULL AND branch_revision IS NULL
      AND prune_after IS NULL AND cleanup_operation_id IS NULL)
    OR (state = 'archived' AND snapshot IS NOT NULL AND branch_revision IS NOT NULL
      AND prune_after IS NOT NULL AND cleanup_operation_id IS NULL)
    OR (state = 'removed' AND snapshot IS NOT NULL AND branch_revision IS NOT NULL
      AND prune_after IS NOT NULL AND cleanup_operation_id IS NOT NULL)
  )
) STRICT, WITHOUT ROWID;
CREATE INDEX session_worktrees_prune ON session_worktrees(state, prune_after);

CREATE TRIGGER session_worktrees_identity_immutable
BEFORE UPDATE OF session_id, source_workspace_id, base_ref, base_revision, branch,
  copied_paths_json, setup_command_json
ON session_worktrees
BEGIN SELECT RAISE(ABORT, 'Session worktree identity is immutable'); END;
CREATE TRIGGER session_worktrees_state_forward
BEFORE UPDATE OF state ON session_worktrees
WHEN NOT (
  NEW.state = OLD.state
  OR (OLD.state = 'active' AND NEW.state = 'archived')
  OR (OLD.state = 'archived' AND NEW.state = 'removed')
)
BEGIN SELECT RAISE(ABORT, 'Session worktree state only moves forward'); END;
CREATE TRIGGER session_worktrees_immutable_delete
BEFORE DELETE ON session_worktrees
BEGIN SELECT RAISE(ABORT, 'Session worktree records are kept'); END;
`;
