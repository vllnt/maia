/**
 * Project setup approval. A Project's setup script runs in each new coding
 * Session worktree after a person confirms it. This table holds the one script
 * digest the person confirmed for a Project's canonical Workspace. A script
 * with another digest, new or changed, waits for a new confirmation, which
 * replaces the row. A confirmation replaces a row and nothing deletes one.
 * A Session's worktree keeps the digest of the script that ran with its setup
 * result.
 */
export const migrationOneHundredThreeSql = `
CREATE TABLE session_worktree_setup_approvals (
  source_workspace_id TEXT PRIMARY KEY NOT NULL
    REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
  setup_digest TEXT NOT NULL CHECK (
    length(setup_digest) = 64 AND setup_digest NOT GLOB '*[^a-f0-9]*'
  ),
  approved_by TEXT NOT NULL CHECK (length(approved_by) >= 1),
  command_id TEXT NOT NULL CHECK (length(command_id) BETWEEN 1 AND 128),
  approved_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

ALTER TABLE session_worktrees ADD COLUMN setup_digest TEXT CHECK (
  setup_digest IS NULL OR (
    length(setup_digest) = 64 AND setup_digest NOT GLOB '*[^a-f0-9]*'
  )
);

CREATE TRIGGER session_worktree_setup_approvals_workspace_immutable
BEFORE UPDATE OF source_workspace_id ON session_worktree_setup_approvals
BEGIN SELECT RAISE(ABORT, 'A setup approval keeps its Workspace'); END;
CREATE TRIGGER session_worktree_setup_approvals_retained
BEFORE DELETE ON session_worktree_setup_approvals
BEGIN SELECT RAISE(ABORT, 'A setup approval is replaced, never deleted'); END;
`;
