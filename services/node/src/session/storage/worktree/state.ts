import type { StoredSession } from "../projection/index.js";

export const withWorktreeState = (
  session: StoredSession,
  state: "active" | "archived" | "removed",
): StoredSession =>
  session.worktree === undefined
    ? session
    : { ...session, worktree: { ...session.worktree, state } };
