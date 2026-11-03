import type {
  ApprovalRespondParameters,
  ApprovalRespondResult,
} from "@maiaos/protocol";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

import {
  COORDINATOR_APPROVAL_ACTOR,
  coordinatorAuthorization,
  type HeadlessApprovals,
} from "./grant.js";
import type { ApprovalAuthorization } from "./respond.js";

/** The one approvals method an answer needs; a narrow type keeps this file out of the service import cycle. */
type Approvals = {
  readonly respond: (
    actorId: string,
    parameters: ApprovalRespondParameters,
    authorize?: ApprovalAuthorization,
  ) => Effect.Effect<ApprovalRespondResult, NodeRuntimeError>;
};

/**
 * A coordinator's answer to a Session's approval, admitted when the
 * Session's Project grants it and the Node started with grants on (D-199).
 * The approval writer checks the grant at the commit; the
 * receipt and event name the coordinator and the guard revision that
 * admitted it. The digest, expiry and replay checks are a person's.
 */
export const coordinatorResponder =
  (approvals: Approvals, mode: HeadlessApprovals = "on") =>
  (
    parameters: ApprovalRespondParameters,
  ): Effect.Effect<ApprovalRespondResult, NodeRuntimeError> =>
    approvals.respond(
      COORDINATOR_APPROVAL_ACTOR,
      parameters,
      coordinatorAuthorization(mode, parameters),
    );

/** The Node API's coordinator answer, from the Node's approvals and its start options. */
export const coordinatorAnswers = (
  database: { readonly approvals: Approvals },
  options: { readonly headlessApprovals?: HeadlessApprovals },
) => ({
  respondAsCoordinator: coordinatorResponder(
    database.approvals,
    options.headlessApprovals,
  ),
});
