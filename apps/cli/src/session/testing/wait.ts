import type { SessionWaitResult } from "@maiaos/sdk";

const sessionIn = (state: "idle" | "running") =>
  ({
    createdAt: "2026-10-31T08:00:00.000Z",
    id: "session_a",
    projectId: "project_a",
    revision: "3",
    schemaVersion: 4,
    state,
    updatedAt: "2026-10-31T08:00:00.000Z",
    workspaceId: "workspace_a",
    workspaceRevision: "1",
  }) as const;

/** A `session.wait` answer that ended at its deadline, and one that reached the state. */
export const waiting: SessionWaitResult = {
  method: "session.wait",
  satisfied: false,
  session: sessionIn("running"),
};
export const reached: SessionWaitResult = {
  method: "session.wait",
  satisfied: true,
  session: sessionIn("idle"),
};

/** A `session.wait` answer for a Session that is idle after a completed turn. */
export const finishedTurn: SessionWaitResult = {
  method: "session.wait",
  satisfied: true,
  session: {
    ...sessionIn("running"),
    activity: "idle",
    latestTurnId: "turn_a",
    latestTurnState: "completed",
  },
};
