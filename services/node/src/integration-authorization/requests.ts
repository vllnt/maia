import { createHash } from "node:crypto";

import {
  INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
  integrationApplyAntigravityResultSchema,
  integrationApplyClaudeCodeResultSchema,
  integrationApplyCodexResultSchema,
  integrationApplyGrokCliResultSchema,
  integrationApplyMaiaAgentResultSchema,
  integrationApplyPiResultSchema,
  integrationPlanAntigravityResultSchema,
  integrationPlanClaudeCodeResultSchema,
  integrationPlanCodexResultSchema,
  integrationPlanGrokCliResultSchema,
  integrationPlanMaiaAgentResultSchema,
  integrationPlanPiResultSchema,
  integrationRemoveAntigravityResultSchema,
  integrationRemoveClaudeCodeResultSchema,
  integrationRemoveCodexResultSchema,
  integrationRemoveGrokCliResultSchema,
  integrationRemoveMaiaAgentResultSchema,
  integrationRemovePiResultSchema,
  integrationStatusAntigravityResultSchema,
  integrationStatusClaudeCodeResultSchema,
  integrationStatusCodexResultSchema,
  integrationStatusGrokCliResultSchema,
  integrationStatusMaiaAgentResultSchema,
  integrationStatusPiResultSchema,
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { ANTIGRAVITY_ACP_ENTRY } from "../executors/antigravity/index.js";
import { GROK_CLI_ACP_ENTRY } from "../executors/grok-cli/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type {
  AuthorizationProjection,
  VendorIntegration,
  VendorOwnerKind,
} from "../runtime/process/resource/integration-authorization/index.js";

import {
  acpIntegrationApplication,
  applyVendorIntegration,
  claudeCodeIntegrationApplication,
  codexIntegrationApplication,
  type IntegrationAuthorizationApplication,
  maiaAgentIntegrationApplication,
  piIntegrationApplication,
  planVendorIntegration,
  removeVendorIntegration,
  requirePlatformIntegrationAuthorization,
  type ShownVendorIntegration,
  showVendorIntegration,
  type VendorIntegrationApplication,
  withPlanAndStatusAdmission,
} from "./application.js";
import { executePiRpcIntegrationAuthorizationRequest } from "./pi-rpc-requests.js";

type IntegrationAuthorizationRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `integration.${string}` }
>;

type ResultSchema = {
  readonly parse: (value: unknown) => LocalNodeSuccessResult;
};

/** One vendor's public result projection: identity, owner kinds, and schemas. */
type VendorRequests = {
  readonly application: VendorIntegrationApplication<VendorIntegration>;
  readonly publicOwnerKinds: (
    ownerKinds: readonly VendorOwnerKind[],
  ) => readonly VendorOwnerKind[];
  readonly results: {
    readonly apply: ResultSchema;
    readonly plan: ResultSchema;
    readonly remove: ResultSchema;
    readonly status: ResultSchema;
  };
};

const codexPublicOwnerKinds = (
  ownerKinds: readonly VendorOwnerKind[],
): readonly VendorOwnerKind[] => {
  const probe = ownerKinds.includes("codex-probe");
  const session = ownerKinds.includes("codex-session");
  if (probe && session) return ["codex-probe", "codex-session"];
  return probe ? ["codex-probe"] : ["codex-session"];
};

const codexRequests: VendorRequests = {
  application: codexIntegrationApplication,
  publicOwnerKinds: codexPublicOwnerKinds,
  results: {
    apply: integrationApplyCodexResultSchema,
    plan: integrationPlanCodexResultSchema,
    remove: integrationRemoveCodexResultSchema,
    status: integrationStatusCodexResultSchema,
  },
};

const claudeCodeRequests: VendorRequests = {
  application: claudeCodeIntegrationApplication,
  // The kinds the approval names, in order: one from before the sign-in owner keeps Sessions alone.
  publicOwnerKinds: (ownerKinds) =>
    (["claude-code-login", "claude-code-session"] as const).filter((kind) =>
      ownerKinds.includes(kind),
    ),
  results: {
    apply: integrationApplyClaudeCodeResultSchema,
    plan: integrationPlanClaudeCodeResultSchema,
    remove: integrationRemoveClaudeCodeResultSchema,
    status: integrationStatusClaudeCodeResultSchema,
  },
};

const maiaAgentRequests: VendorRequests = {
  application: maiaAgentIntegrationApplication,
  publicOwnerKinds: () => ["maia-agent-session"],
  results: {
    apply: integrationApplyMaiaAgentResultSchema,
    plan: integrationPlanMaiaAgentResultSchema,
    remove: integrationRemoveMaiaAgentResultSchema,
    status: integrationStatusMaiaAgentResultSchema,
  },
};

const piRequests: VendorRequests = {
  application: piIntegrationApplication,
  publicOwnerKinds: () => ["pi-session"],
  results: {
    apply: integrationApplyPiResultSchema,
    plan: integrationPlanPiResultSchema,
    remove: integrationRemovePiResultSchema,
    status: integrationStatusPiResultSchema,
  },
};

const antigravityRequests: VendorRequests = {
  application: acpIntegrationApplication(ANTIGRAVITY_ACP_ENTRY),
  publicOwnerKinds: () => ["antigravity-session"],
  results: {
    apply: integrationApplyAntigravityResultSchema,
    plan: integrationPlanAntigravityResultSchema,
    remove: integrationRemoveAntigravityResultSchema,
    status: integrationStatusAntigravityResultSchema,
  },
};

const grokCliRequests: VendorRequests = {
  application: acpIntegrationApplication(GROK_CLI_ACP_ENTRY),
  publicOwnerKinds: () => ["grok-cli-session"],
  results: {
    apply: integrationApplyGrokCliResultSchema,
    plan: integrationPlanGrokCliResultSchema,
    remove: integrationRemoveGrokCliResultSchema,
    status: integrationStatusGrokCliResultSchema,
  },
};

const requestDigest = (request: IntegrationAuthorizationRequest): string =>
  createHash("sha256")
    .update(JSON.stringify([request.method, request.parameters]))
    .digest("hex");

const publicAuthorizationIdentity = (
  vendor: VendorRequests,
  authorization: AuthorizationProjection,
) => ({
  adapterVersion: authorization.adapterVersion,
  executableSha256: authorization.executableSha256,
  ownerKinds: vendor.publicOwnerKinds(authorization.ownerKinds),
  planDigest: authorization.planDigest,
  planId: authorization.planId,
  revision: authorization.revision,
  sandboxPolicyRevision: authorization.sandboxPolicyRevision,
  vouchPolicyRevision: authorization.vouchPolicyRevision,
});

const resultIdentity = (vendor: VendorRequests) => ({
  integration: vendor.application.integration,
  releaseQualified: false as const,
  schemaVersion: INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
});

type AvailableStatus = Exclude<ShownVendorIntegration, undefined>;

const statusNextAction = (state: AuthorizationProjection["state"]) => {
  switch (state) {
    case "active":
      return "none" as const;
    case "cleanup_unknown":
      return "inspect_cleanup_unknown" as const;
    case "replaced":
    case "revoked":
      return "plan_and_apply" as const;
    case "revoking":
      return "wait_for_revocation" as const;
  }
};

const availableStatusItem = (
  vendor: VendorRequests,
  shown: AvailableStatus,
) => {
  const state = shown.authorization.state;
  const revoking = state === "revoking" || state === "cleanup_unknown";
  return {
    activeUnsettledPermits:
      state === "active" ? shown.activeUnsettledPermits : 0,
    authorization: {
      ...publicAuthorizationIdentity(vendor, shown.authorization),
      state,
    },
    authorizationAvailable: true as const,
    nextAction: statusNextAction(state),
    revokingUnsettledPermits: revoking ? shown.revokingUnsettledPermits : 0,
  };
};

const statusItem = (vendor: VendorRequests, shown: ShownVendorIntegration) =>
  shown === undefined
    ? {
        authorizationAvailable: false as const,
        nextAction: "plan_and_apply" as const,
        reason: "no_authorization" as const,
      }
    : availableStatusItem(vendor, shown);

const executePlanRequest = Effect.fn(
  "IntegrationAuthorization.executePlanRequest",
)(function* (
  application: IntegrationAuthorizationApplication,
  vendor: VendorRequests,
  input: { readonly commandId: string; readonly requestDigest: string },
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  const plan = yield* withPlanAndStatusAdmission(
    application,
    planVendorIntegration(application, vendor.application, input),
  );
  return vendor.results.plan.parse({
    ...resultIdentity(vendor),
    method: `integration.plan.${vendor.application.integration}`,
    plan: {
      ...plan,
      target: {
        ...plan.target,
        ownerKinds: vendor.publicOwnerKinds(plan.target.ownerKinds),
      },
    },
  });
});

const inactiveApply = (vendor: VendorRequests): NodeRuntimeError =>
  makeNodeRuntimeError(
    "storage_corrupt",
    `The ${vendor.application.label} integration apply did not produce active authority.`,
  );

const executeApplyRequest = Effect.fn(
  "IntegrationAuthorization.executeApplyRequest",
)(function* (
  application: IntegrationAuthorizationApplication,
  vendor: VendorRequests,
  input: {
    readonly commandId: string;
    readonly planId: string;
    readonly requestDigest: string;
  },
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  const applied = yield* applyVendorIntegration(
    application,
    vendor.application,
    input,
  );
  if (applied.authorization.state !== "active")
    return yield* Effect.fail(inactiveApply(vendor));
  return vendor.results.apply.parse({
    ...resultIdentity(vendor),
    authorization: {
      ...publicAuthorizationIdentity(vendor, applied.authorization),
      state: "active",
    },
    delivery: applied.delivery,
    method: `integration.apply.${vendor.application.integration}`,
    outcome: "applied",
    receipt: applied.receipt,
  });
});

const executeStatusRequest = Effect.fn(
  "IntegrationAuthorization.executeStatusRequest",
)(function* (
  application: IntegrationAuthorizationApplication,
  vendor: VendorRequests,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  const shown = yield* withPlanAndStatusAdmission(
    application,
    showVendorIntegration(application, vendor.application),
  );
  yield* application.onIntegrationStatusRead?.(
    vendor.application.integration,
  ) ?? Effect.void;
  return vendor.results.status.parse({
    ...resultIdentity(vendor),
    items: [statusItem(vendor, shown)],
    method: `integration.status.${vendor.application.integration}`,
  });
});

type Removed = Effect.Success<ReturnType<typeof removeVendorIntegration>>;

const removalResult = (
  vendor: VendorRequests,
  removed: Removed,
): LocalNodeSuccessResult => {
  const state = removed.authorization.state;
  if (state !== "revoked" && state !== "cleanup_unknown") {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      `The ${vendor.application.label} integration removal did not reach a terminal state.`,
    );
  }
  return vendor.results.remove.parse({
    ...resultIdentity(vendor),
    authorization: {
      ...publicAuthorizationIdentity(vendor, removed.authorization),
      state,
    },
    delivery: removed.delivery,
    invalidatedIssuedPermits: removed.invalidatedIssuedPermits,
    method: `integration.remove.${vendor.application.integration}`,
    outcome: state,
    receipt: removed.receipt,
    remainingUnsettledPermits: removed.remainingUnsettledPermits,
  });
};

const executeRemoveRequest = Effect.fn(
  "IntegrationAuthorization.executeRemoveRequest",
)(function* (
  application: IntegrationAuthorizationApplication,
  vendor: VendorRequests,
  input: { readonly commandId: string; readonly requestDigest: string },
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  return removalResult(
    vendor,
    yield* removeVendorIntegration(application, vendor.application, input),
  );
});

type VendorRequest = Exclude<
  IntegrationAuthorizationRequest,
  { readonly method: `integration.${string}.pi-rpc` }
>;
type ApplyRequest = Extract<
  VendorRequest,
  { readonly method: `integration.apply.${string}` }
>;
type RemoveRequest = Extract<
  VendorRequest,
  { readonly method: `integration.remove.${string}` }
>;

const isApplyRequest = (request: VendorRequest): request is ApplyRequest =>
  request.method.startsWith("integration.apply.");

const isRemoveRequest = (request: VendorRequest): request is RemoveRequest =>
  request.method.startsWith("integration.remove.");

const vendorRequestsFor = (request: VendorRequest): VendorRequests => {
  if (request.method.endsWith(".claude-code")) return claudeCodeRequests;
  if (request.method.endsWith(".pi")) return piRequests;
  if (request.method.endsWith(".antigravity")) return antigravityRequests;
  if (request.method.endsWith(".grok-cli")) return grokCliRequests;
  return request.method.endsWith(".maia-agent")
    ? maiaAgentRequests
    : codexRequests;
};

const executeVendorRequest = Effect.fn(
  "IntegrationAuthorization.executeVendorRequest",
)(function* (
  application: IntegrationAuthorizationApplication,
  request: VendorRequest,
  envelopeCommandId: string,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  const vendor = vendorRequestsFor(request);
  yield* requirePlatformIntegrationAuthorization(vendor.application.label);
  const digest = requestDigest(request);
  if (isApplyRequest(request))
    return yield* executeApplyRequest(application, vendor, {
      commandId: request.parameters.commandId,
      planId: request.parameters.planId,
      requestDigest: digest,
    });
  if (isRemoveRequest(request))
    return yield* executeRemoveRequest(application, vendor, {
      commandId: request.parameters.commandId,
      requestDigest: digest,
    });
  return request.method.startsWith("integration.plan.")
    ? yield* executePlanRequest(application, vendor, {
        commandId: envelopeCommandId,
        requestDigest: digest,
      })
    : yield* executeStatusRequest(application, vendor);
});

/** The managed Pi RPC worker keeps its own requests until its removal (H5). */
const isPiRpcRequest = (
  request: IntegrationAuthorizationRequest,
): request is Exclude<IntegrationAuthorizationRequest, VendorRequest> =>
  request.method.endsWith(".pi-rpc");

export const executeIntegrationAuthorizationRequest = Effect.fn(
  "IntegrationAuthorization.executeRequest",
)(function* (
  application: IntegrationAuthorizationApplication,
  request: IntegrationAuthorizationRequest,
  envelopeCommandId: string,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  return isPiRpcRequest(request)
    ? yield* executePiRpcIntegrationAuthorizationRequest(
        application,
        request,
        envelopeCommandId,
      )
    : yield* executeVendorRequest(application, request, envelopeCommandId);
});
