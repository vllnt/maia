import type { Session } from "@maiaos/sdk";

import type { TimelineTurn } from "./timeline.js";

/** Which Session actions can do anything now; the Node still decides. */
export type SessionActions = {
  /** Archive takes a coding Session with an active worktree. */
  readonly archive: boolean;
  /** A turn waits in the queue, dispatches or runs. */
  readonly interrupt: boolean;
  readonly resume: boolean;
  readonly stop: boolean;
};

const OPEN_TURNS = new Set<TimelineTurn["state"]>([
  "dispatching",
  "queued",
  "running",
]);
/** `session.resume` takes a stopped or failed Session. */
const RESUMABLE = new Set<Session["state"]>(["failed", "stopped"]);
const SETTLED = new Set<Session["state"]>(["stopped", "stopping"]);

export const sessionActions = (
  session: Session | undefined,
  turns: readonly TimelineTurn[],
): SessionActions => ({
  archive: session?.worktree?.state === "active",
  interrupt: turns.some((turn) => OPEN_TURNS.has(turn.state)),
  resume: session !== undefined && RESUMABLE.has(session.state),
  stop: session !== undefined && !SETTLED.has(session.state),
});
