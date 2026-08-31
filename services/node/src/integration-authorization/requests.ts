import { createHash } from "node:crypto";

import {
  INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
  type IntegrationAuthorization,
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";
import type { AuthorizationProjection } from "../runtime/process/resource/integration-authorization/index.js";

import {
  applyCodexIntegration,
  type IntegrationAuthorizationApplication,
  planCodexIntegration,
  removeCodexIntegration,
  requireDarwinIntegrationAuthorization,
  showCodexIntegration,
  type ShownCodexIntegration,
  withPlanAndStatusAdmission,
} from "./application.js";
import { executePiRpcIntegrationAuthorizationRequest } from "./pi-rpc-requests.js";

type IntegrationAuthorizationRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `integration.${string}` }
>;
type PlanRequest = Extract<
  IntegrationAuthorizationRequest,
  { readonly method: "integration.plan.codex" }
>;
type ApplyRequest = Extract<
  IntegrationAuthorizationRequest,
  { readonly method: "integration.apply.codex" }
>;
type RemoveRequest = Extract<
  IntegrationAuthorizationRequest,
  { readonly method: "integration.remove.codex" }
>;

const requestDigest = (request: IntegrationAuthorizationRequest): string =>
  createHash("sha256")
    .update(JSON.stringify([request.method, request.parameters]))
    .digest("hex");

const publicOwnerKinds = (
  ownerKinds: AuthorizationProjection["ownerKinds"],
): IntegrationAuthorization["ownerKinds"] => {
  const probe = ownerKinds.includes("codex-probe");
  const session = ownerKinds.includes("codex-session");
  if (probe && session) return ["codex-probe", "codex-session"];
  return probe ? ["codex-probe"] : ["codex-session"];
};

type PublicAuthorizationIdentity = Omit<
  Extract<IntegrationAuthorization, { readonly state: "active" }>,
  "state"
>;

const publicAuthorizationIdentity = (
  authorization: AuthorizationProjection,
): PublicAuthorizationIdentity => ({
  adapterVersion: authorization.adapterVersion,
  executableSha256: authorization.executableSha256,
  ownerKinds: publicOwnerKinds(authorization.ownerKinds),
  planDigest: authorization.planDigest,
  planId: authorization.planId,
  revision: authorization.revision,
  sandboxPolicyRevision: authorization.sandboxPolicyRevision,
  vouchPolicyRevision: authorization.vouchPolicyRevision,
});

const integrationResultIdentity = {
  integration: "codex" as const,
  releaseQualified: false as const,
  schemaVersion: INTEGRATION_AUTHORIZATION_SCHEMA_VERSION as 1,
};

type AvailableStatus = Exclude<ShownCodexIntegration, undefined>;

const activeStatusItem = (shown: AvailableStatus) => ({
  activeUnsettledPermits: shown.activeUnsettledPermits,
  authorization: {
    ...publicAuthorizationIdentity(shown.authorization),
    state: "active" as const,
  },
  authorizationAvailable: true as const,
  nextAction: "none" as const,
  revokingUnsettledPermits: 0 as const,
});

const revokingStatusItem = (shown: AvailableStatus) => ({
  activeUnsettledPermits: 0 as const,
  authorization: {
    ...publicAuthorizationIdentity(shown.authorization),
    state: "revoking" as const,
  },
  authorizationAvailable: true as const,
  nextAction: "wait_for_revocation" as const,
  revokingUnsettledPermits: shown.revokingUnsettledPermits,
});

const cleanupUnknownStatusItem = (shown: AvailableStatus) => ({
  activeUnsettledPermits: 0 as const,
  authorization: {
    ...publicAuthorizationIdentity(shown.authorization),
    state: "cleanup_unknown" as const,
  },
  authorizationAvailable: true as const,
  nextAction: "inspect_cleanup_unknown" as const,
  revokingUnsettledPermits: shown.revokingUnsettledPermits,
});

const replacedStatusItem = (shown: AvailableStatus) => ({
  activeUnsettledPermits: 0 as const,
  authorization: {
    ...publicAuthorizationIdentity(shown.authorization),
    state: "replaced" as const,
  },
  authorizationAvailable: true as const,
  nextAction: "plan_and_apply" as const,
  revokingUnsettledPermits: 0 as const,
});

const revokedStatusItem = (shown: AvailableStatus) => ({
  activeUnsettledPermits: 0 as const,
  authorization: {
    ...publicAuthorizationIdentity(shown.authorization),
    state: "revoked" as const,
  },
  authorizationAvailable: true as const,
  nextAction: "plan_and_apply" as const,
  revokingUnsettledPermits: 0 as const,
});

const availableStatusItem = (shown: AvailableStatus) => {
  switch (shown.authorization.state) {
    case "active":
      return activeStatusItem(shown);
    case "cleanup_unknown":
      return cleanupUnknownStatusItem(shown);
    case "revoking":
      return revokingStatusItem(shown);
    case "replaced":
      return replacedStatusItem(shown);
    case "revoked":
      return revokedStatusItem(shown);
  }
};

const statusItem = (shown: ShownCodexIntegration) =>
  shown === undefined
    ? {
        authorizationAvailable: false as const,
        nextAction: "plan_and_apply" as const,
        reason: "no_authorization" as const,
      }
    : availableStatusItem(shown);

const executePlanRequest = Effect.fn(
  "IntegrationAuthorization.executePlanRequest",
)(function* (
  application: IntegrationAuthorizationApplication,
  request: PlanRequest,
  envelopeCommandId: string,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  const plan = yield* withPlanAndStatusAdmission(
    application,
    planCodexIntegration(application, {
      commandId: envelopeCommandId,
      requestDigest: requestDigest(request),
    }),
  );
  return {
    ...integrationResultIdentity,
    method: "integration.plan.codex",
    plan: {
      ...plan,
      target: {
        ...plan.target,
        ownerKinds: publicOwnerKinds(plan.target.ownerKinds),
      },
    },
  };
});

const executeApplyRequest = Effect.fn(
  "IntegrationAuthorization.executeApplyRequest",
)(function* (
  application: IntegrationAuthorizationApplication,
  request: ApplyRequest,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  const applied = yield* applyCodexIntegration(application, {
    commandId: request.parameters.commandId,
    planId: request.parameters.planId,
    requestDigest: requestDigest(request),
  });
  if (applied.authorization.state !== "active") {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The Codex integration apply did not produce active authority.",
      ),
    );
  }
  return {
    ...integrationResultIdentity,
    authorization: {
      ...publicAuthorizationIdentity(applied.authorization),
      state: "active",
    },
    delivery: applied.delivery,
    method: "integration.apply.codex",
    outcome: "applied",
    receipt: applied.receipt,
  };
});

const executeStatusRequest = Effect.fn(
  "IntegrationAuthorization.executeStatusRequest",
)(function* (
  application: IntegrationAuthorizationApplication,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  const shown = yield* withPlanAndStatusAdmission(
    application,
    showCodexIntegration(application),
  );
  return {
    ...integrationResultIdentity,
    items: [statusItem(shown)],
    method: "integration.status.codex",
  };
});

type Removed = Effect.Success<ReturnType<typeof removeCodexIntegration>>;

const removalCommon = (removed: Removed) => ({
  ...integrationResultIdentity,
  delivery: removed.delivery,
  invalidatedIssuedPermits: removed.invalidatedIssuedPermits,
  method: "integration.remove.codex" as const,
  receipt: removed.receipt,
  remainingUnsettledPermits: removed.remainingUnsettledPermits,
});

const revokedRemovalResult = (removed: Removed): LocalNodeSuccessResult => ({
  ...removalCommon(removed),
  authorization: {
    ...publicAuthorizationIdentity(removed.authorization),
    state: "revoked",
  },
  outcome: "revoked",
});

const unknownRemovalResult = (removed: Removed): LocalNodeSuccessResult => ({
  ...removalCommon(removed),
  authorization: {
    ...publicAuthorizationIdentity(removed.authorization),
    state: "cleanup_unknown",
  },
  outcome: "cleanup_unknown",
});

const removalResult = (removed: Removed): LocalNodeSuccessResult => {
  const state = removed.authorization.state;
  if (state === "revoked") return revokedRemovalResult(removed);
  if (state === "cleanup_unknown") return unknownRemovalResult(removed);
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The Codex integration removal did not reach a terminal state.",
  );
};

const executeRemoveRequest = Effect.fn(
  "IntegrationAuthorization.executeRemoveRequest",
)(function* (
  application: IntegrationAuthorizationApplication,
  request: RemoveRequest,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  return removalResult(
    yield* removeCodexIntegration(application, {
      commandId: request.parameters.commandId,
      requestDigest: requestDigest(request),
    }),
  );
});

export const executeIntegrationAuthorizationRequest = Effect.fn(
  "IntegrationAuthorization.executeRequest",
)(function* (
  application: IntegrationAuthorizationApplication,
  request: IntegrationAuthorizationRequest,
  envelopeCommandId: string,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  switch (request.method) {
    case "integration.apply.pi-rpc":
    case "integration.plan.pi-rpc":
    case "integration.remove.pi-rpc":
    case "integration.status.pi-rpc":
      return yield* executePiRpcIntegrationAuthorizationRequest(
        application,
        request,
        envelopeCommandId,
      );
    case "integration.plan.codex":
      yield* requireDarwinIntegrationAuthorization();
      return yield* executePlanRequest(application, request, envelopeCommandId);
    case "integration.apply.codex":
      yield* requireDarwinIntegrationAuthorization();
      return yield* executeApplyRequest(application, request);
    case "integration.status.codex":
      yield* requireDarwinIntegrationAuthorization();
      return yield* executeStatusRequest(application);
    case "integration.remove.codex":
      yield* requireDarwinIntegrationAuthorization();
      return yield* executeRemoveRequest(application, request);
  }
});
