import type {
  ApprovalRespondParameters,
  ApprovalRespondResult,
  LocalNodeRequestEnvelope,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";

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
