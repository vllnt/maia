import { randomUUID } from "node:crypto";

import { Effect } from "effect";

import type { NodeRuntimeError } from "../../../errors/index.js";
import type {
  ProcessOwnerKind,
  ProcessResourceLaunchRequest,
  ProcessTreeContainment,
} from "../contract/index.js";
import {
  dispatchIntegrationPermit,
  integrationAuthorizationStoragePolicy,
  issueIntegrationPermit,
  listUnsettledPermits,
  settleIntegrationPermit,
  showIntegrationAuthorization,
  startIntegrationPermit,
  type VendorIntegration,
  type VendorOwnerKind,
} from "../integration-authorization/index.js";

import { commandIdFor, nowIso, requestDigestFor } from "./commands.js";
import type { AuthorizationDatabase } from "./connection.js";
import { lateLaunch, launchDenied, storageFailure } from "./errors.js";

export type VendorLaunchOwner = {
  readonly commandId: string;
  readonly kind: VendorOwnerKind;
  readonly sessionId?: string;
  readonly workspaceId?: string;
};

export type VendorPolicy = {
  readonly adapterVersion: string;
  readonly sandboxPolicyRevision: string;
  readonly vouchPolicyRevision: string;
};

export type ShownAuthorization = NonNullable<
  ReturnType<typeof showIntegrationAuthorization>
>["authorization"];

/** A command-scoped launch: a Codex probe or a Claude Code sign-in, bound to no Session. */
export const commandScoped = (kind: ProcessOwnerKind): boolean =>
  kind === "claude-code-login" || kind === "codex-probe";

export const showAuthorization = (
  database: AuthorizationDatabase,
  integration: VendorIntegration,
): Effect.Effect<
  ReturnType<typeof showIntegrationAuthorization>,
  NodeRuntimeError
> =>
  Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to read integration authorization."),
    try: () => showIntegrationAuthorization(database, integration),
  });

export type LaunchRequestScope = {
  readonly integration: VendorIntegration;
  readonly owner: VendorLaunchOwner;
  readonly request: ProcessResourceLaunchRequest;
};

/** Admits the exact executable the active authorization of this vendor names. */
export const resolveActiveAuthorization = Effect.fn(
  "VendorAuth.resolveActiveAuthorization",
)(function* (
  database: AuthorizationDatabase,
  scope: LaunchRequestScope,
): Effect.fn.Return<ShownAuthorization, NodeRuntimeError> {
  const shown = yield* showAuthorization(database, scope.integration);
  const ownerKinds: readonly ProcessOwnerKind[] =
    shown?.authorization.ownerKinds ?? [];
  if (
    shown?.authorization.state !== "active" ||
    shown.authorization.executablePath !== scope.request.executable ||
    !ownerKinds.includes(scope.owner.kind)
  ) {
    return yield* Effect.fail(launchDenied());
  }
  return shown.authorization;
});

const issuePermitInput = (
  input: LaunchRequestScope & { readonly policy: VendorPolicy },
) => {
  const fenceId = `fence_${randomUUID().replaceAll("-", "")}`;
  return {
    commandId: commandIdFor(
      "issue",
      `${input.owner.commandId}:${input.owner.kind}:${input.request.executable}:${fenceId}`,
    ),
    fenceId,
    integration: input.integration,
    ownerKind: input.owner.kind,
    policy: input.policy,
    recordedAt: nowIso(),
    requestDigest: requestDigestFor({
      owner: input.owner,
      phase: "issue",
      policy: input.policy,
      request: {
        arguments_: input.request.arguments_,
        executable: input.request.executable,
        workingDirectory: input.request.workingDirectory,
      },
    }),
    scopeCommandId: input.owner.commandId,
    scopeSessionId: commandScoped(input.owner.kind)
      ? undefined
      : input.owner.sessionId,
  };
};

export const issuePermit = Effect.fn("VendorAuth.issuePermit")(function* (
  database: AuthorizationDatabase,
  input: LaunchRequestScope & { readonly policy: VendorPolicy },
) {
  const requestInput = issuePermitInput(input);
  return yield* Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to issue integration permit."),
    try: () => issueIntegrationPermit(database, requestInput).permit,
  });
});

type PermitTransitionInput = {
  readonly integration: VendorIntegration;
  readonly permitId: string;
  readonly policy: VendorPolicy;
  readonly revision: string;
};

const dispatchPermitInput = (input: PermitTransitionInput) => ({
  commandId: commandIdFor("dispatch", input.permitId),
  integration: input.integration,
  permitId: input.permitId,
  policy: input.policy,
  recordedAt: nowIso(),
  requestDigest: requestDigestFor({
    permitId: input.permitId,
    phase: "dispatch",
    policy: input.policy,
    revision: input.revision,
  }),
  revision: input.revision,
});

export const dispatchPermit = Effect.fn("VendorAuth.dispatchPermit")(function* (
  database: AuthorizationDatabase,
  input: PermitTransitionInput,
) {
  const requestInput = dispatchPermitInput(input);
  return yield* Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to dispatch integration permit."),
    try: () => dispatchIntegrationPermit(database, requestInput).permit,
  });
});

type PermitStartInput = PermitTransitionInput & {
  readonly containment?: ProcessTreeContainment;
  readonly processTreeId: string;
};

const startPermitInput = (input: PermitStartInput) => ({
  commandId: commandIdFor("start", `${input.permitId}:${input.processTreeId}`),
  ...(input.containment === undefined
    ? {}
    : { containmentJson: JSON.stringify(input.containment) }),
  integration: input.integration,
  permitId: input.permitId,
  policy: input.policy,
  processTreeId: input.processTreeId,
  recordedAt: nowIso(),
  requestDigest: requestDigestFor({
    ...(input.containment === undefined
      ? {}
      : { containment: input.containment }),
    permitId: input.permitId,
    phase: "start",
    policy: input.policy,
    processTreeId: input.processTreeId,
    revision: input.revision,
  }),
  revision: input.revision,
});

export const startPermit = Effect.fn("VendorAuth.startPermit")(function* (
  database: AuthorizationDatabase,
  input: PermitStartInput,
) {
  const requestInput = startPermitInput(input);
  const result = yield* Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to start integration permit."),
    try: () => startIntegrationPermit(database, requestInput),
  });
  if (result.permit.state !== "started") {
    return yield* Effect.fail(
      Date.parse(requestInput.recordedAt) >= Date.parse(result.permit.expiresAt)
        ? lateLaunch()
        : launchDenied(),
    );
  }
});

export type SettlementReason =
  "cleanup_unknown" | "completed" | "failed" | "revoked_after_start";

export const settlePermit = Effect.fn("VendorAuth.settlePermit")(function* (
  database: AuthorizationDatabase,
  input: {
    readonly integration: VendorIntegration;
    readonly permitId: string;
    readonly reason: SettlementReason;
  },
) {
  const recordedAt = nowIso();
  yield* Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to settle integration permit."),
    try: () =>
      settleIntegrationPermit(database, {
        commandId: commandIdFor("settle", `${input.permitId}:${input.reason}`),
        integration: input.integration,
        permitId: input.permitId,
        reason: input.reason,
        recordedAt,
        requestDigest: requestDigestFor({
          permitId: input.permitId,
          phase: "settle",
          reason: input.reason,
        }),
      }),
  });
});

export const listRecoveryPermits = (
  database: AuthorizationDatabase,
  revision: string,
) =>
  Effect.try({
    catch: (error) =>
      storageFailure(error, "Failed to query unsettled integration permits."),
    try: () =>
      listUnsettledPermits(
        database,
        revision,
        integrationAuthorizationStoragePolicy.maxUnsettledPermitsPerAuthorization,
      ),
  });
