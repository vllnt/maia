import { join } from "node:path";

import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";
import type {
  PiRpcLaunchAuthorization,
  ProcessResourceLaunchRequest,
} from "../../../../runtime/process/resource/contract/index.js";
import type {
  PiRpcAuthorizationProjection,
  PiRpcPermitTerminalReason,
} from "../../authorization/index.js";
import {
  buildPiRpcLaunchPlan,
  type PiRpcArtifactIdentity,
  type PiRpcLaunchPlan,
  resolvePiRpcArtifact,
} from "../../contract/index.js";

import { authorizationMatchesPiRpcArtifact } from "./artifact.js";
import {
  lifecycleCommand,
  permitIdentity,
  type PiRpcProbeIdentity,
  type PiRpcProbePermitLifecycle,
  requestDigest,
  settlePiRpcProbePermitOnce,
} from "./permit.js";
import { piRpcPublicProbeProcessPolicy } from "./probe-contract.js";

const preparedArtifactFailure = () =>
  makeNodeRuntimeError(
    "path_invalid",
    "The authorized Pi RPC artifact changed before process START.",
  );

const resolvePreparedArtifact = Effect.fn(
  "PiRpcRuntimeProbe.resolvePreparedArtifact",
)(function* (
  lifecycle: PiRpcProbePermitLifecycle,
  selectedPiExecutablePath: string,
) {
  const artifact = yield* Effect.try({
    catch: preparedArtifactFailure,
    try: () =>
      resolvePiRpcArtifact({
        interpreterPath: lifecycle.authorization.artifact.interpreterPath,
        piExecutablePath: selectedPiExecutablePath,
      }),
  });
  if (!authorizationMatchesPiRpcArtifact(lifecycle.authorization, artifact))
    return yield* Effect.fail(preparedArtifactFailure());
});

const startPermit = Effect.fn("PiRpcRuntimeProbe.startPermit")(function* (
  lifecycle: PiRpcProbePermitLifecycle,
  selectedPiExecutablePath: string,
  processTreeId: string,
) {
  yield* resolvePreparedArtifact(lifecycle, selectedPiExecutablePath);
  yield* lifecycle.application.database.startPiRpcIntegrationPermit({
    commandId: lifecycleCommand("start", lifecycle.identity.seed),
    ...permitIdentity(lifecycle.authorization),
    permitId: lifecycle.identity.permitId,
    processTreeId,
    requestDigest: requestDigest("start", {
      permitId: lifecycle.identity.permitId,
      processTreeId,
    }),
  });
});

const settleTreeReason = (
  reason: Parameters<PiRpcLaunchAuthorization["onTreeSettled"]>[0],
): PiRpcPermitTerminalReason => reason;

type LaunchAuthorizationInput = {
  readonly authorization: PiRpcAuthorizationProjection;
  readonly lifecycle: PiRpcProbePermitLifecycle;
  readonly plan: PiRpcLaunchPlan;
  readonly request: ProcessResourceLaunchRequest & {
    readonly owner: ProcessResourceLaunchRequest["owner"] & {
      readonly commandId: string;
      readonly kind: "pi-rpc-probe";
      readonly sessionId: string;
    };
  };
  readonly selectedPiExecutablePath: string;
};

const launchCallbacks = (
  input: LaunchAuthorizationInput,
): Pick<
  PiRpcLaunchAuthorization,
  "onLaunchFailed" | "onPreparedToStart" | "onTreeSettled"
> => ({
  onLaunchFailed: (reason) =>
    settlePiRpcProbePermitOnce(
      input.lifecycle,
      reason === "cleanup_unknown" ? "cleanup_unknown" : "failed",
    ),
  onPreparedToStart: (processTreeId) =>
    startPermit(input.lifecycle, input.selectedPiExecutablePath, processTreeId),
  onTreeSettled: (reason) =>
    settlePiRpcProbePermitOnce(input.lifecycle, settleTreeReason(reason)),
});

export const launchAuthorization = (
  input: LaunchAuthorizationInput,
): PiRpcLaunchAuthorization => ({
  ...launchCallbacks(input),
  artifact: input.plan.artifact,
  authorizationRevision: input.authorization.revision,
  fenceId: input.lifecycle.identity.fenceId,
  launchRequest: input.request,
  nativeSession: {
    activation: { kind: "fresh" },
    directory: input.plan.sessionDirectory,
    id: input.lifecycle.identity.runtimeSessionId,
  },
  permitId: input.lifecycle.identity.permitId,
  policy: permitIdentity(input.authorization).policy,
});

const runtimeRoot = (nodePrivateRoot: string, sessionId: string): string =>
  join(nodePrivateRoot, "harness", "pi-rpc", sessionId);

export const launchPlan = (
  artifact: PiRpcArtifactIdentity,
  identity: PiRpcProbeIdentity,
  nodePrivateRoot: string,
): PiRpcLaunchPlan =>
  buildPiRpcLaunchPlan({
    activation: { kind: "fresh", sessionId: identity.runtimeSessionId },
    artifact,
    nodePrivateRoot,
    workingDirectory: runtimeRoot(nodePrivateRoot, identity.runtimeSessionId),
  });

export const launchRequest = (
  commandId: string,
  plan: PiRpcLaunchPlan,
): ProcessResourceLaunchRequest & {
  readonly owner: ProcessResourceLaunchRequest["owner"] & {
    readonly commandId: string;
    readonly kind: "pi-rpc-probe";
    readonly sessionId: string;
  };
} => ({
  arguments_: plan.arguments_,
  environment: plan.environment,
  executable: plan.executable,
  limits: piRpcPublicProbeProcessPolicy.limits,
  owner: {
    commandId,
    kind: "pi-rpc-probe",
    sessionId: plan.activation.sessionId,
  },
  standardInput: "pipe",
  streamLimits: piRpcPublicProbeProcessPolicy.streamLimits,
  workingDirectory: plan.workingDirectory,
});
