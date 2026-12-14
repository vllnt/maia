import {
  type GoalListParameters,
  localNodeRequestPayloadSchema,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../runtime/errors/index.js";

import {
  type GoalKernelRequest,
  type GoalRequest,
  type GoalResult,
  type GoalStoreContext,
  isGoalRequest,
} from "./contract.js";
import { listGoals } from "./list.js";
import { mutateGoal } from "./mutations.js";
import { confirmPause, previewPause } from "./pause.js";
import { showGoal } from "./reads.js";

/** A goal request the kernel does not run. */
type GoalStoreRequest = Exclude<GoalRequest, GoalKernelRequest>;

/** The protocol schema owns every bound, the goal text's included; `accepts` names the methods the caller runs. */
export const decodeGoalRequest = <TRequest extends GoalRequest>(
  request: GoalRequest,
  accepts: (request: GoalRequest) => request is TRequest,
): TRequest => {
  try {
    const parsed = localNodeRequestPayloadSchema.parse(request);
    if (isGoalRequest(parsed) && accepts(parsed)) return parsed;
  } catch {
    throw makeNodeRuntimeError("frame_invalid", "The goal request is invalid.");
  }
  throw makeNodeRuntimeError("frame_invalid", "The goal method is invalid.");
};

/**
 * The person at the operator client lists every goal of the Project. A
 * Session lists through `listSessionGoals`, which takes its role from the
 * caller; one acting here has no known reach, so the list fails closed.
 */
const listAsPerson = (
  context: GoalStoreContext,
  parameters: GoalListParameters,
) => {
  if (context.actingSessionId !== undefined)
    throw makeNodeRuntimeError(
      SESSION_ROLE_DENIED_ERROR_CODE,
      "A Session lists goals with its own credential, by its role.",
    );
  return listGoals(context.database, { kind: "person" }, parameters);
};

/** One request against the store; every failure leaves as a typed Node error. */
export const executeGoalStoreRequest = (
  context: GoalStoreContext,
  input: GoalStoreRequest,
): GoalResult => {
  const request = decodeGoalRequest(
    input,
    (parsed): parsed is GoalStoreRequest => parsed.method !== "goal.mark",
  );
  try {
    if (request.method === "goal.show")
      return showGoal(context, request.parameters);
    if (request.method === "goal.list")
      return listAsPerson(context, request.parameters);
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
