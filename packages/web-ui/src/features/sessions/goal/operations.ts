import type {
  GoalClearResult,
  GoalSetResult,
  GoalUpdateResult,
  LocalNodeClient,
  LocalNodeRequestOptions,
  SessionGoal,
} from "@maiaos/sdk";

import type { CommandCall } from "../../../command/index.js";

/** The longest goal text the Node takes, in UTF-8 bytes: the protocol's `MAX_GOAL_TEXT_BYTES`, which the SDK root does not re-export. */
export const MAX_GOAL_TEXT_BYTES = 131_072;

/** A Session's goal as the Node holds it: the text, its revision (a decimal string) and the time of the set or update. */
export type Goal = SessionGoal;

/** What `goal.show` answers that the screen uses: the goal, or `null` when the Session has none. */
export type ShownGoal = { readonly goal: Goal | null };

/** What a person changes about a goal: the text to set, the text and revision to update, or the revision to clear. */
export type GoalChange =
  | { readonly expectedRevision: string; readonly kind: "clear" }
  | {
      readonly expectedRevision: string;
      readonly kind: "update";
      readonly text: string;
    }
  | { readonly kind: "set"; readonly text: string };

/** What a goal mutation answers: whether the Node took it as new or had it already, and which operation ran. */
export type GoalChanged = GoalClearResult | GoalSetResult | GoalUpdateResult;

/** `goal.show`: the Session's goal, or `null` for none. */
export const showGoal = (
  client: LocalNodeClient,
  sessionId: string,
  options: LocalNodeRequestOptions,
): Promise<ShownGoal> => client.showGoal({ sessionId }, options);

/** A goal change and the Session it applies to. */
type GoalChangeRequest = {
  readonly change: GoalChange;
  readonly sessionId: string;
};

/**
 * `goal.set`, `goal.update` or `goal.clear` of a Session under one command ID.
 * An update or clear carries the revision the person saw, so the Node refuses
 * it as `storage_conflict` when the goal changed since.
 */
export const changeGoal = (
  client: LocalNodeClient,
  { change, sessionId }: GoalChangeRequest,
  { commandId, options }: CommandCall,
): Promise<GoalChanged> => {
  switch (change.kind) {
    case "set":
      return client.setGoal(
        { commandId, sessionId, text: change.text },
        options,
      );
    case "update":
      return client.updateGoal(
        {
          commandId,
          expectedRevision: change.expectedRevision,
          sessionId,
          text: change.text,
        },
        options,
      );
    case "clear":
      return client.clearGoal(
        { commandId, expectedRevision: change.expectedRevision, sessionId },
        options,
      );
  }
};
