import type { StoredSession } from "../../../../storage/projection/index.js";

/**
 * A Session takes a turn while it runs, and while it starts or recovers: the
 * turn waits in its queue until it runs. A send through a client resumes or
 * starts any other Session first (`resumeForSend`); this refuses the rest.
 */
export const SENDABLE_STATES: ReadonlySet<StoredSession["state"]> = new Set([
  "recovering",
  "running",
  "starting",
]);

/** What makes a Session that takes no turn take one, where no send resumed it. */
export const notRunningStep = (state: StoredSession["state"]): string => {
  if (state === "idle") return "start it, then send the turn";
  return state === "stopping"
    ? "send the turn again once it stopped"
    : "resume it, then send the turn";
};
