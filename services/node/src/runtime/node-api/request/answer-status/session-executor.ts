import {
  type LocalNodeRequestEnvelope,
  type LocalNodeRequestPayload,
  type LocalNodeStatusResult,
  type LocalNodeSuccessResult,
  SESSION_ROLE_DENIED_ERROR_CODE,
  SESSION_ROLE_OPERATIONS,
  type SessionRole,
} from "@maiaos/protocol";
import { Effect, Option, Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  makeSaturatedError,
  type NodeRuntimeError,
} from "../../../errors/index.js";

import {
  authenticatedStatusOutcome,
  type LocalNodeRequestOutcome,
  mutatingControlMethods,
  successResponse,
} from "./executor.js";

/**
 * Session requests share a pool apart from the operator's, so a swarm of
 * workers cannot starve the operator's own requests.
 */
const SESSION_REQUEST_LIMIT = 4;

export type SessionCredentialRequestExecutor = (
  request: LocalNodeRequestEnvelope,
  credential: Uint8Array,
) => Effect.Effect<LocalNodeRequestOutcome, NodeRuntimeError>;

export type SessionControlRequest = Exclude<
  LocalNodeRequestPayload,
  { readonly method: "node.shutdown" | "node.status" }
>;

export type SessionCredentialExecutorInput<
  TPrincipal extends { readonly role: SessionRole },
> = {
  /** Runs one role-allowed operation as the principal; it owns the scoping. */
  readonly execute: (
    principal: TPrincipal,
    request: SessionControlRequest,
    commandId: string,
  ) => Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError>;
  /** Every failure is `authentication_failed`. */
  readonly resolve: (
    credential: Uint8Array,
  ) => Effect.Effect<TPrincipal, NodeRuntimeError>;
  readonly status: (
    hostHealthDetail?: "pressure" | true,
  ) => Effect.Effect<LocalNodeStatusResult>;
};

const roleDenied = (role: SessionRole, method: string) =>
  makeNodeRuntimeError(
    SESSION_ROLE_DENIED_ERROR_CODE,
    `The ${role} role of this Session credential does not allow ${method}.`,
  );

const saturated = () =>
  makeSaturatedError(
    "admission",
    "The Node's Session request limit was reached.",
  );

const isControlRequest = (
  payload: LocalNodeRequestPayload,
): payload is SessionControlRequest =>
  payload.method !== "node.shutdown" && payload.method !== "node.status";

/**
 * Authenticates a Session's own credential, then admits the operations of
 * its role and no other: the gate runs before any handler or storage.
 */
export const makeSessionCredentialRequestExecutor = <
  TPrincipal extends { readonly role: SessionRole },
>(
  input: SessionCredentialExecutorInput<TPrincipal>,
): SessionCredentialRequestExecutor => {
  const admission = Semaphore.makeUnsafe(SESSION_REQUEST_LIMIT);
  return (request, credential) =>
    Effect.gen(function* () {
      const principal = yield* input.resolve(credential);
      const { messageId, payload } = request;
      if (!SESSION_ROLE_OPERATIONS[principal.role].includes(payload.method))
        return yield* Effect.fail(roleDenied(principal.role, payload.method));
      if (!isControlRequest(payload))
        return yield* authenticatedStatusOutcome(input, messageId, payload);
      const admitted = yield* admission.withPermitsIfAvailable(1)(
        input.execute(principal, payload, messageId),
      );
      if (Option.isNone(admitted)) return yield* Effect.fail(saturated());
      return {
        ...(mutatingControlMethods.has(payload.method)
          ? { mutation: true as const }
          : {}),
        response: successResponse(admitted.value, messageId),
        stop: false,
      };
    });
};
