/**
 * Unarchive (`session.unarchive`): an archived coding Session's worktree may
 * become active again, before the Node prunes it. The state trigger now
 * admits archived to active beside its forward moves; a removed worktree
 * still never comes back, and an active row still holds no snapshot, branch
 * revision or prune time.
 */
export const migrationOneHundredTwentyNineSql = `
DROP TRIGGER session_worktrees_state_forward;
CREATE TRIGGER session_worktrees_state_forward
BEFORE UPDATE OF state ON session_worktrees
WHEN NOT (
  NEW.state = OLD.state
  OR (OLD.state = 'active' AND NEW.state = 'archived')
  OR (OLD.state = 'archived' AND NEW.state IN ('active', 'removed'))
)
BEGIN SELECT RAISE(ABORT, 'Session worktree state moves forward, or back to active from archived'); END;
`;
