import type {
  ApprovalRespondParameters,
  ApprovalRespondResult,
  LocalNodeRequestEnvelope,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";

import { type LocalNodeRequestOutcome, successResponse } from "./executor.js";

export type CoordinatorApprovalRequestExecutor = (
  request: LocalNodeRequestEnvelope,
) => Effect.Effect<LocalNodeRequestOutcome, NodeRuntimeError>;

/**
 * Runs the one operation a coordinator reaches beyond the operator's
 * executor: its `approval.respond`, whose grant the handler checks.
 */
export const makeCoordinatorApprovalRequestExecutor =
  (
    respond: (
      parameters: ApprovalRespondParameters,
    ) => Effect.Effect<ApprovalRespondResult, NodeRuntimeError>,
  ): CoordinatorApprovalRequestExecutor =>
  ({ messageId, payload }) =>
    payload.method === "approval.respond"
      ? respond(payload.parameters).pipe(
          Effect.map((result) => ({
            response: successResponse(result, messageId),
            stop: false,
          })),
        )
      : Effect.fail(
          makeNodeRuntimeError(
            "internal_error",
            "The coordinator approval executor takes approval.respond only.",
          ),
        );

/**
 * A Session the coordinator or a bot creates is a worker unless the request
 * names a role (D-480): both act with the operator's actor, and the Node's
 * orchestrator default belongs to a person's own create. A host-authority
 * create takes no worker role, and the coordinator cannot send one.
 */
export const withWorkerRole = (
  request: LocalNodeRequestEnvelope,
): LocalNodeRequestEnvelope => {
  const { payload } = request;
  return payload.method === "session.create" &&
    payload.parameters.role === undefined &&
    payload.parameters.hostAuthority !== true
    ? {
        ...request,
        payload: {
          ...payload,
          parameters: { ...payload.parameters, role: "worker" },
        },
      }
    : request;
};
