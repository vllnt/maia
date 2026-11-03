import type { Session, SessionActivity } from "@maiaos/protocol";

/** The Session states, as the protocol names them. */
export type ActivityState = Session["state"];

/** The facts that decide a Session's activity. */
export type ActivityFacts = {
  /** The earliest pending approval that is still live, if any. */
  readonly frontApprovalId?: string;
  /** Whether any turn waits, dispatches or runs. */
  readonly hasActiveTurn: boolean;
  readonly state: ActivityState;
};

/** A Session's activity, and the approval it waits on when `waiting_approval`. */
export type ActivityValue = {
  readonly activity: SessionActivity;
  readonly approvalId?: string;
};

/** Whether the state means the Session cannot take work now. */
const isStoppedState = (state: ActivityState): boolean => {
  switch (state) {
    case "failed":
    case "recovering":
    case "starting":
    case "stopped":
    case "stopping":
      return true;
    case "idle":
    case "interrupted":
    case "running":
    case "waiting-approval":
      return false;
    default:
      return state satisfies never;
  }
};

/**
 * What a Session is doing: stopped, waiting for an approval, working on a
 * turn, or idle. A stopped Session reports stopped whatever else is pending.
 */
export const activityOf = (facts: ActivityFacts): ActivityValue => {
  if (isStoppedState(facts.state)) {
    return { activity: "stopped" };
  }
  if (facts.frontApprovalId !== undefined) {
    return { activity: "waiting_approval", approvalId: facts.frontApprovalId };
  }
  return { activity: facts.hasActiveTurn ? "working" : "idle" };
};
