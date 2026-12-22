import { createHash } from "node:crypto";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

export type PortLeaseRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `port.lease.${string}` }
>;
export type PortLeaseMutationRequest = Exclude<
  PortLeaseRequest,
  { readonly method: "port.lease.list" }
>;
export type PortLeaseResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `port.lease.${string}` }
>;

/**
 * Who asks: the operator's actor for receipts and its principal for
 * free-standing leases, or a Session acting through its own credential
 * (`sessionId`), which leases, lists, renews and releases no lease but its own.
 */
export type PortLeaseActor = {
  readonly actorId: string;
  readonly principalId: string;
  readonly sessionId?: string;
};

export type PortLeaseCommandIdentity = {
  readonly actorId: string;
  readonly commandId: string;
  readonly method: PortLeaseMutationRequest["method"];
  readonly requestDigest: string;
};

export const isPortLeaseRequest = (
  request: LocalNodeRequestPayload,
): request is PortLeaseRequest => request.method.startsWith("port.lease.");

const nothing: null = JSON.parse("null");

const canonicalInput = (
  request: PortLeaseMutationRequest,
): readonly unknown[] => {
  switch (request.method) {
    case "port.lease.acquire":
      return [
        request.parameters.purpose,
        request.parameters.sessionId ?? nothing,
        request.parameters.count ?? 1,
        request.parameters.preferred ?? nothing,
      ];
    case "port.lease.release":
      return [request.parameters.leaseId];
    case "port.lease.renew":
      return [request.parameters.leaseId, request.parameters.expectedRevision];
  }
};

/** Binds a command id to the actor, method and exact input, so a retry replays and a reuse conflicts. */
export const portLeaseCommandIdentity = (
  actorId: string,
  request: PortLeaseMutationRequest,
): PortLeaseCommandIdentity => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.port-lease/command/v1",
        actorId,
        request.method,
        request.parameters.commandId,
        canonicalInput(request),
      ]),
    )
    .digest("hex"),
});
