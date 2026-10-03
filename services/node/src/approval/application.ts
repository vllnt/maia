import type {
  ApprovalListResult,
  ApprovalRespondResult,
  ApprovalShowResult,
  LocalNodeRequestPayload,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { ApprovalService } from "./service.js";

export type ApprovalRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `approval.${string}` }
>;

export const isApprovalRequest = (
  request: LocalNodeRequestPayload,
): request is ApprovalRequest => request.method.startsWith("approval.");

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Approvals require an authenticated operator without an Invocation attachment.",
  );

const unavailable = () =>
  makeNodeRuntimeError(
    "command_not_implemented",
    "This Node holds no worker approvals.",
  );

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. Coordinators and Session credentials never reach this handler: the
 * transport refuses them first. An attached principal is never upgraded.
 */
export const executeApprovalRequest = Effect.fn("Approval.executeRequest")(
  function* (
    services: {
      readonly approvals?: ApprovalService;
      readonly profile: string;
    },
    request: ApprovalRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<
    ApprovalListResult | ApprovalRespondResult | ApprovalShowResult,
    NodeRuntimeError
  > {
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const approvals = services.approvals;
    if (approvals === undefined) return yield* Effect.fail(unavailable());
    if (request.method === "approval.list")
      return yield* approvals.list(request.parameters);
    if (request.method === "approval.show")
      return yield* approvals.show(request.parameters.approvalId);
    const client = yield* showAuthenticatedClientContext(services.profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    return yield* approvals.respond(client.actorId, request.parameters);
  },
);
