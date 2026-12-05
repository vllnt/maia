import { MAX_GOAL_HISTORY } from "@maiaos/protocol";

import { readNode, writeNode } from "../connection";

import type { GoalSpec, GoalUpdate } from "./draft";

/** A Session's goal with its newest versions, the current one first (`goal.show`). */
export const readGoal = (sessionId: string) =>
  readNode((client, options) =>
    client.showGoal({ history: MAX_GOAL_HISTORY, sessionId }, options),
  );

/** Gives a Session with no goal its goal: `goal.set`, version 1 or the next after a clear. */
export const setGoal = (sessionId: string, spec: GoalSpec) =>
  writeNode((client, { commandId, options }) =>
    client.setGoal({ ...spec, commandId, sessionId }, options),
  );

/**
 * Changes a goal's text, its lines or both: `goal.update`, compare-and-set on
 * the revision the page read. The Node makes it the next version and steers a
 * running turn with it.
 */
export const updateGoal = (
  sessionId: string,
  expectedRevision: string,
  update: GoalUpdate,
) =>
  writeNode((client, { commandId, options }) =>
    client.updateGoal(
      { ...update, commandId, expectedRevision, sessionId },
      options,
    ),
  );
