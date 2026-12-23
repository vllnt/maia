import type { PiRpcRuntimeProbeResult } from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";

import {
  activeAuthorization,
  type AuthorizedProbeInput,
  incompatible,
  piFailureReason,
  type PiRpcRuntimeProbeApplication,
  type PiRpcRuntimeProbeService,
  prepareAuthorizedProbe,
  projectResult,
  selectInstalledPiExecutable,
  settlePiRpcProbePermitOnce,
  unavailable,
} from "./pipeline/index.js";
import { probeAuthorizedPiRpcNoModel } from "./probe.js";
export {
  piRpcPublicProbeProcessPolicy,
  type PiRpcRuntimeProbeApplication,
  type PiRpcRuntimeProbeService,
} from "./pipeline/index.js";
export {
  authorizationMatchesPiRpcArtifact,
  projectPiRpcArtifactAuthorization,
} from "./pipeline/index.js";
export {
  issueAndDispatchPiRpcProbePermit,
  makePiRpcProbePermitLifecycle,
  type PiRpcProbeIdentity,
  type PiRpcProbePermitIssueInput,
  type PiRpcProbePermitLifecycle,
  settlePiRpcProbePermitOnce,
} from "./pipeline/index.js";

const executePreparedProbe = Effect.fn("PiRpcRuntimeProbe.executePrepared")(
  function* (
    input: AuthorizedProbeInput,
    prepared: Effect.Success<ReturnType<typeof prepareAuthorizedProbe>>,
  ) {
    const startedAt = yield* Clock.monotonicTimeNanos;
    const outcome = yield* Effect.result(
      probeAuthorizedPiRpcNoModel({
        authorization: prepared.authorization,
        launchPlan: prepared.plan,
        manager: input.application.manager,
      }),
    );
    return { outcome, startedAt };
  },
);

const projectAuthorizedProbeOutcome = Effect.fn(
  "PiRpcRuntimeProbe.projectOutcome",
)(function* (
  input: AuthorizedProbeInput,
  prepared: Effect.Success<ReturnType<typeof prepareAuthorizedProbe>>,
  execution: Effect.Success<ReturnType<typeof executePreparedProbe>>,
) {
  if (execution.outcome._tag === "Failure") {
    const failure = execution.outcome.failure;
    yield* settlePiRpcProbePermitOnce(
      prepared.lifecycle,
      failure.reason === "cleanup_unknown" ? "cleanup_unknown" : "failed",
    );
    return yield* incompatible(
      piFailureReason(failure),
      input.authorization.artifact.packageVersion,
    );
  }
  yield* settlePiRpcProbePermitOnce(prepared.lifecycle, "completed");
  const endedAt = yield* Clock.monotonicTimeNanos;
  return yield* projectResult({
    automaticCompactionEnabled: false,
    automaticRetryEnabled: false,
    executableVersion: input.authorization.artifact.packageVersion,
    handshakeMilliseconds: Math.min(
      5000,
      Math.ceil(Number(endedAt - execution.startedAt) / 1_000_000),
    ),
    platform: { family: "unix", os: "macos" },
    status: "ready",
  });
});

const runAuthorizedProbe = Effect.fn("PiRpcRuntimeProbe.runAuthorized")(
  function* (
    input: AuthorizedProbeInput,
  ): Effect.fn.Return<PiRpcRuntimeProbeResult, NodeRuntimeError> {
    const prepared = yield* prepareAuthorizedProbe(input);
    return yield* Effect.gen(function* () {
      const execution = yield* executePreparedProbe(input, prepared);
      return yield* projectAuthorizedProbeOutcome(input, prepared, execution);
    }).pipe(
      Effect.onInterrupt(() =>
        settlePiRpcProbePermitOnce(prepared.lifecycle, "failed"),
      ),
    );
  },
);

export const probePiRpcRuntime = Effect.fn("PiRpcRuntimeProbe.probe")(
  function* (
    application: PiRpcRuntimeProbeApplication,
    input: { readonly commandId: string; readonly nodePrivateRoot: string },
  ): Effect.fn.Return<PiRpcRuntimeProbeResult, NodeRuntimeError> {
    if (process.platform !== "darwin")
      return yield* incompatible("platform_unsupported");
    const authorization = yield* activeAuthorization(application.database);
    if (authorization === undefined)
      return yield* unavailable("integration_not_authorized");
    const selected = yield* selectInstalledPiExecutable(
      application.installedHarnesses,
    );
    if (selected.state === "not_found")
      return yield* unavailable("executable_not_found");
    if (selected.state === "blocked")
      return yield* incompatible(
        "identity_mismatch",
        authorization.artifact.packageVersion,
      );
    return yield* runAuthorizedProbe({
      application,
      authorization,
      commandId: input.commandId,
      nodePrivateRoot: input.nodePrivateRoot,
      selectedPiExecutablePath: selected.path,
    });
  },
);

export const makePiRpcRuntimeProbeService = (
  application: PiRpcRuntimeProbeApplication,
): PiRpcRuntimeProbeService => ({
  probe: (commandId, nodePrivateRoot) =>
    probePiRpcRuntime(application, { commandId, nodePrivateRoot }),
});
