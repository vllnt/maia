import { createHash } from "node:crypto";

import {
  INTEGRATION_AUTHORIZATION_SCHEMA_VERSION,
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
  type PiRpcIntegrationAuthorization,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { PiRpcAuthorizationProjection } from "../harness/pi-rpc/authorization/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { IntegrationAuthorizationApplication } from "./application.js";
import {
  applyPiRpcIntegration,
  currentPiRpcPlanInterpreterVersion,
  planPiRpcIntegration,
  removePiRpcIntegration,
  requirePiRpcIntegrationPlatform,
  showPiRpcIntegration,
  withPiRpcPlanAdmission,
} from "./pi-rpc-application.js";

type PiRpcRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | "integration.apply.pi-rpc"
      | "integration.plan.pi-rpc"
      | "integration.remove.pi-rpc"
      | "integration.status.pi-rpc";
  }
>;

const requestDigest = (request: PiRpcRequest): string =>
  createHash("sha256")
    .update(JSON.stringify([request.method, request.parameters]))
    .digest("hex");

const resultIdentity = {
  integration: "pi-rpc" as const,
  releaseQualified: false as const,
  schemaVersion: INTEGRATION_AUTHORIZATION_SCHEMA_VERSION as 1,
};

const fileIdentity = (value: {
  readonly device: number;
  readonly inode: number;
  readonly sizeBytes: number;
}) => ({
  device: value.device.toString(),
  inode: value.inode.toString(),
  sizeBytes: value.sizeBytes.toString(),
});

const publicOwnerKinds = (
  ownerKinds: PiRpcAuthorizationProjection["ownerKinds"],
): PiRpcIntegrationAuthorization["ownerKinds"] => {
  const probe = ownerKinds.includes("pi-rpc-probe");
  const session = ownerKinds.includes("pi-rpc-session");
  if (probe && session) return ["pi-rpc-probe", "pi-rpc-session"];
  if (probe) return ["pi-rpc-probe"];
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The Pi RPC integration owner set is invalid.",
  );
};

const publicAuthorizationIdentity = (
  authorization: PiRpcAuthorizationProjection,
): Omit<PiRpcIntegrationAuthorization, "state"> => ({
  adapterVersion: authorization.adapterVersion,
  conversationPolicyRevision: authorization.conversationPolicyRevision,
  entryFileIdentity: fileIdentity(authorization.artifact.entryIdentity),
  entrySha256: authorization.artifact.entrySha256,
  interpreterArchitecture: authorization.artifact.interpreterArchitecture,
  interpreterFileIdentity: fileIdentity(
    authorization.artifact.interpreterIdentity,
  ),
  interpreterSha256: authorization.artifact.interpreterSha256,
  interpreterVersion: authorization.artifact.interpreterVersion,
  ownerKinds: publicOwnerKinds(authorization.ownerKinds),
  packageClosureBytes: authorization.artifact.totalBytes.toString(),
  packageClosureEntries: authorization.artifact.fileCount,
  packageClosureSha256: authorization.artifact.closureSha256,
  packageManifestSha256: authorization.artifact.packageManifestSha256,
  packageName: authorization.artifact.packageName,
  packageVersion: authorization.artifact.packageVersion,
  planDigest: authorization.planDigest,
  planId: authorization.planId,
  revision: authorization.revision,
  vouchPolicyRevision: authorization.vouchPolicyRevision,
});

type PlanRequest = Extract<
  PiRpcRequest,
  { readonly method: "integration.plan.pi-rpc" }
>;

type Planned = Effect.Success<ReturnType<typeof planPiRpcIntegration>>;

const publicPlanTarget = (plan: Planned, version: "24.24.0") => ({
  adapter: "pi-rpc" as const,
  adapterVersion: plan.target.adapterVersion,
  conversationPolicyRevision: plan.target.conversationPolicyRevision,
  entry: {
    identity: fileIdentity(plan.target.artifact.entryIdentity),
    path: plan.target.artifact.entryPath,
    sha256: plan.target.artifact.entrySha256,
  },
  interpreter: {
    architecture: plan.target.artifact.interpreterArchitecture,
    identity: fileIdentity(plan.target.artifact.interpreterIdentity),
    path: plan.target.artifact.interpreterPath,
    sha256: plan.target.artifact.interpreterSha256,
    version,
  },
  ownerKinds: publicOwnerKinds(plan.target.ownerKinds),
  packageClosure: {
    closureSha256: plan.target.artifact.closureSha256,
    entryCount: plan.target.artifact.fileCount,
    manifestFormat: "maia.pi-package-closure/v1" as const,
    manifestSha256: plan.target.artifact.packageManifestSha256,
    packageName: plan.target.artifact.packageName,
    packageRoot: plan.target.artifact.packageRootPath,
    packageVersion: plan.target.artifact.packageVersion,
    totalBytes: plan.target.artifact.totalBytes.toString(),
  },
  vouchPolicyRevision: plan.target.vouchPolicyRevision,
});

const publicPlan = (plan: Planned, version: "24.24.0") => ({
  createdAt: plan.createdAt,
  expiresAt: plan.expiresAt,
  integration: "pi-rpc" as const,
  planBytes: plan.planBytes,
  planDigest: plan.planDigest,
  planId: plan.planId,
  target: publicPlanTarget(plan, version),
});

const executePlan = Effect.fn("IntegrationAuthorization.executePiRpcPlan")(
  function* (
    application: IntegrationAuthorizationApplication,
    request: PlanRequest,
    envelopeCommandId: string,
  ): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
    const plan = yield* withPiRpcPlanAdmission(
      application,
      planPiRpcIntegration(application, {
        commandId: envelopeCommandId,
        requestDigest: requestDigest(request),
      }),
    );
    const version = yield* currentPiRpcPlanInterpreterVersion(plan);
    return {
      ...resultIdentity,
      method: "integration.plan.pi-rpc",
      plan: publicPlan(plan, version),
    };
  },
);

type ApplyRequest = Extract<
  PiRpcRequest,
  { readonly method: "integration.apply.pi-rpc" }
>;

const executeApply = Effect.fn("IntegrationAuthorization.executePiRpcApply")(
  function* (
    application: IntegrationAuthorizationApplication,
    request: ApplyRequest,
  ): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
    const applied = yield* applyPiRpcIntegration(application, {
      commandId: request.parameters.commandId,
      planId: request.parameters.planId,
      requestDigest: requestDigest(request),
    });
    if (applied.authorization.state !== "active")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_corrupt",
          "The Pi RPC apply did not produce active authority.",
        ),
      );
    return {
      ...resultIdentity,
      authorization: {
        ...publicAuthorizationIdentity(applied.authorization),
        state: "active",
      },
      delivery: applied.delivery,
      method: "integration.apply.pi-rpc",
      outcome: "applied",
      receipt: applied.receipt,
    };
  },
);

type Shown = Effect.Success<ReturnType<typeof showPiRpcIntegration>>;
type AvailableShown = Exclude<Shown, undefined>;

const activeStatusItem = (shown: AvailableShown) => ({
  activeUnsettledPermits: shown.activeUnsettledPermits,
  authorization: {
    ...publicAuthorizationIdentity(shown.authorization),
    state: "active" as const,
  },
  authorizationAvailable: true as const,
  nextAction: "none" as const,
  revokingUnsettledPermits: 0 as const,
});

const revokingStatusItem = (shown: AvailableShown) => ({
  activeUnsettledPermits: 0 as const,
  authorization: {
    ...publicAuthorizationIdentity(shown.authorization),
    state: "revoking" as const,
  },
  authorizationAvailable: true as const,
  nextAction: "wait_for_revocation" as const,
  revokingUnsettledPermits: shown.revokingUnsettledPermits,
});

const cleanupUnknownStatusItem = (shown: AvailableShown) => ({
  activeUnsettledPermits: 0 as const,
  authorization: {
    ...publicAuthorizationIdentity(shown.authorization),
    state: "cleanup_unknown" as const,
  },
  authorizationAvailable: true as const,
  nextAction: "inspect_cleanup_unknown" as const,
  revokingUnsettledPermits: shown.revokingUnsettledPermits,
});

const inactiveStatusItem = (
  shown: AvailableShown,
  state: "replaced" | "revoked",
) => ({
  activeUnsettledPermits: 0 as const,
  authorization: {
    ...publicAuthorizationIdentity(shown.authorization),
    state,
  },
  authorizationAvailable: true as const,
  nextAction: "plan_and_apply" as const,
  revokingUnsettledPermits: 0 as const,
});

const statusItem = (shown: Shown) => {
  if (shown === undefined)
    return {
      authorizationAvailable: false as const,
      nextAction: "plan_and_apply" as const,
      reason: "no_authorization" as const,
    };
  if (shown.authorization.state === "active") return activeStatusItem(shown);
  if (shown.authorization.state === "revoking")
    return revokingStatusItem(shown);
  if (shown.authorization.state === "cleanup_unknown")
    return cleanupUnknownStatusItem(shown);
  if (shown.authorization.state === "revoked")
    return inactiveStatusItem(shown, "revoked");
  return inactiveStatusItem(shown, "replaced");
};

const executeStatus = Effect.fn("IntegrationAuthorization.executePiRpcStatus")(
  function* (
    application: IntegrationAuthorizationApplication,
  ): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
    const shown = yield* withPiRpcPlanAdmission(
      application,
      showPiRpcIntegration(application),
    );
    return {
      ...resultIdentity,
      items: [statusItem(shown)],
      method: "integration.status.pi-rpc",
    };
  },
);

type RemoveRequest = Extract<
  PiRpcRequest,
  { readonly method: "integration.remove.pi-rpc" }
>;

type Removed = Effect.Success<ReturnType<typeof removePiRpcIntegration>>;

const publicRemoveResult = <TState extends "cleanup_unknown" | "revoked">(
  removed: Removed,
  state: TState,
) => ({
  ...resultIdentity,
  authorization: {
    ...publicAuthorizationIdentity(removed.authorization),
    state,
  },
  delivery: removed.delivery,
  invalidatedIssuedPermits: removed.invalidatedIssuedPermits,
  method: "integration.remove.pi-rpc" as const,
  outcome: state,
  receipt: removed.receipt,
  remainingUnsettledPermits: removed.remainingUnsettledPermits,
});

const executeRemove = Effect.fn("IntegrationAuthorization.executePiRpcRemove")(
  function* (
    application: IntegrationAuthorizationApplication,
    request: RemoveRequest,
  ): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
    const removed = yield* removePiRpcIntegration(application, {
      commandId: request.parameters.commandId,
      requestDigest: requestDigest(request),
    });
    const state = removed.authorization.state;
    if (state !== "revoked" && state !== "cleanup_unknown")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_corrupt",
          "The Pi RPC removal did not reach a terminal state.",
        ),
      );
    return state === "revoked"
      ? publicRemoveResult(removed, "revoked")
      : publicRemoveResult(removed, "cleanup_unknown");
  },
);

export const executePiRpcIntegrationAuthorizationRequest = Effect.fn(
  "IntegrationAuthorization.executePiRpcRequest",
)(function* (
  application: IntegrationAuthorizationApplication,
  request: PiRpcRequest,
  envelopeCommandId: string,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  yield* requirePiRpcIntegrationPlatform();
  switch (request.method) {
    case "integration.apply.pi-rpc":
      return yield* executeApply(application, request);
    case "integration.plan.pi-rpc":
      return yield* executePlan(application, request, envelopeCommandId);
    case "integration.remove.pi-rpc":
      return yield* executeRemove(application, request);
    case "integration.status.pi-rpc":
      return yield* executeStatus(application);
  }
});
