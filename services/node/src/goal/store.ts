import { localNodeRequestPayloadSchema } from "@maiaos/protocol";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../runtime/errors/index.js";

import {
  type GoalRequest,
  type GoalResult,
  type GoalStoreContext,
  isGoalRequest,
} from "./contract.js";
import { mutateGoal } from "./mutations.js";
import { confirmPause, previewPause } from "./pause.js";
import { showGoal } from "./reads.js";

/** The protocol schema owns every bound, the goal text's included. */
const decodeRequest = (request: GoalRequest): GoalRequest => {
  try {
    const parsed = localNodeRequestPayloadSchema.parse(request);
    if (isGoalRequest(parsed)) return parsed;
  } catch {
    throw makeNodeRuntimeError("frame_invalid", "The goal request is invalid.");
  }
  throw makeNodeRuntimeError("frame_invalid", "The goal method is invalid.");
};

/** One request against the store; every failure leaves as a typed Node error. */
export const executeGoalStoreRequest = (
  context: GoalStoreContext,
  input: GoalRequest,
): GoalResult => {
  const request = decodeRequest(input);
  try {
    if (request.method === "goal.show")
      return showGoal(context, request.parameters.sessionId);
    if (request.method === "session.pause.preview")
      return previewPause(context, request.parameters);
    return request.method === "session.pause.confirm"
      ? confirmPause(context, request.parameters)
      : mutateGoal(context, request);
  } catch (error) {
    throw asNodeRuntimeError(
      error,
      "storage_failed",
      "The goal request could not be completed.",
    );
  }
};
