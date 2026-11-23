import type {
  Routine,
  RoutinePauseResult,
  RoutineResumeResult,
} from "@maiaos/sdk";

import { makeRoutine } from "../../../testing/fixture-node.js";

const at = "2026-10-02T12:00:00.000Z";

/** The fixture Routine as a pause leaves it, or as a disable does: no next fire. */
export const inactiveRoutine = (
  state: "disabled" | "paused",
  revision = "1",
): Routine => {
  const { nextFireAt, ...rest } = makeRoutine(1);
  return { ...rest, revision, state };
};

/** The fixture Routine, active at a revision. */
export const activeRoutine = (revision = "1"): Routine => ({
  ...makeRoutine(1),
  revision,
});

const receiptOf = (
  method: string,
  routine: Routine,
  commandId: string,
): RoutinePauseResult["receipt"] => ({
  actorId: "user_01",
  aggregateRevision: routine.revision,
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: routine.id, type: "routine" },
  updatedAt: at,
});

/** What the Node answers a pause with: the fixture Routine paused at `revision`, bound to the command. */
export const pauseResult = (
  commandId: string,
  revision = "2",
): RoutinePauseResult => {
  const routine = inactiveRoutine("paused", revision);
  return {
    delivery: "new",
    method: "routine.pause",
    receipt: receiptOf("routine.pause", routine, commandId),
    routine,
  };
};

/** What the Node answers a resume with: the fixture Routine active at `revision`, bound to the command. */
export const resumeResult = (
  commandId: string,
  revision = "3",
): RoutineResumeResult => {
  const routine = activeRoutine(revision);
  return {
    delivery: "new",
    method: "routine.resume",
    receipt: receiptOf("routine.resume", routine, commandId),
    routine,
  };
};
