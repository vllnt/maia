import type {
  GoalClearResult,
  GoalSetResult,
  GoalShowResult,
  GoalUpdateResult,
} from "@maiaos/sdk";

import type { Reply } from "../../../../testing/scripted-transport.js";
import type { Goal, GoalChanged } from "../operations.js";

/** The protocol's `null`, which the lint forbids as a literal. */
export const nil: null = JSON.parse("null");

export const SESSION = "session_01";

/** A goal as the Node answers it: every field the protocol requires, at revision 3. */
export const GOAL: Goal = {
  budget: nil,
  digest: `sha256:${"a".repeat(64)}`,
  dod: [],
  revision: "3",
  sessionId: SESSION,
  setAt: "2026-11-23T09:30:00.000Z",
  state: "active",
  text: "Ship the panel.",
  version: 1,
};

/** The text an update of `GOAL` carries. */
export const NEXT_TEXT = "New goal.";

/** What `goal.show` answers: the goal, or none for a Session that never had one. */
export const shown = (goal: Goal | null): GoalShowResult => ({
  goal,
  method: "goal.show",
  revision: goal?.revision ?? nil,
  sessionId: SESSION,
});

const receiptOf = (
  method: GoalChanged["method"],
  revision: string,
  commandId: string,
): GoalChanged["receipt"] => ({
  actorId: "actor_local_user",
  aggregateRevision: revision,
  commandId,
  createdAt: GOAL.setAt,
  eventCursor: "7",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: SESSION, type: "session-goal" },
  updatedAt: GOAL.setAt,
});

const clearResult = (commandId: string): GoalClearResult => ({
  commandId,
  delivery: "new",
  expectedRevision: GOAL.revision,
  method: "goal.clear",
  receipt: receiptOf("goal.clear", "4", commandId),
  revision: "4",
  sessionId: SESSION,
});

const setResult = (commandId: string): GoalSetResult => ({
  commandId,
  delivery: "new",
  goal: { ...GOAL, revision: "1" },
  method: "goal.set",
  receipt: receiptOf("goal.set", "1", commandId),
});

const updateResult = (commandId: string): GoalUpdateResult => ({
  commandId,
  delivery: "new",
  expectedRevision: GOAL.revision,
  goal: { ...GOAL, revision: "4", text: NEXT_TEXT },
  method: "goal.update",
  receipt: receiptOf("goal.update", "4", commandId),
});

/**
 * What the Node answers a goal mutation with, for the requests
 * `{ text: GOAL.text }` (set), `{ expectedRevision: GOAL.revision, text:
 * NEXT_TEXT }` (update) and `{ expectedRevision: GOAL.revision }` (clear): the
 * result the protocol schemas decode, with the receipt that binds it.
 */
export const changed = (
  method: GoalChanged["method"],
  commandId: string,
): GoalChanged => {
  switch (method) {
    case "goal.clear":
      return clearResult(commandId);
    case "goal.set":
      return setResult(commandId);
    case "goal.update":
      return updateResult(commandId);
  }
};

/** A scripted Node's answer to a mutation of `method`: `changed`, with the command ID of the request. */
export const answerChange =
  (method: GoalChanged["method"]) =>
  (parameters: unknown): Reply => {
    const commandId: unknown =
      parameters !== null && typeof parameters === "object"
        ? Reflect.get(parameters, "commandId")
        : undefined;
    return {
      result: changed(method, typeof commandId === "string" ? commandId : ""),
    };
  };
