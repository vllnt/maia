import { Effect, type Scope, Stream } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors.js";
import type {
  ManagedOrdinaryProcess,
  ManagedProcess,
  ManagedProcessInput,
  PiRpcLaunchAuthorization,
  ProcessResourceManagerService,
} from "../../runtime/process/resource/contract/contract.js";
import {
  hasAuthorizedSpawn,
  processResourceManagerAuthorizedSpawn,
} from "../../runtime/process/resource/contract/internal-spawn.js";

import {
  type PiRpcFailure,
  piRpcFailure,
  type PiRpcProcess,
  type PiRpcProcessExit,
} from "./contract/index.js";

const transportFailure = (message: string): PiRpcFailure =>
  piRpcFailure("transport_failed", message);

const cleanupFailure = (message: string): PiRpcFailure =>
  piRpcFailure("cleanup_unknown", message);

const launchFailure = (error: NodeRuntimeError): PiRpcFailure => {
  if (error.code === "saturated") {
    return piRpcFailure(
      "saturated",
      "The Pi RPC process manager is saturated.",
    );
  }
  if (
    error.code === "outcome_unknown" ||
    error.code === "resource_cleanup_failed"
  ) {
    return cleanupFailure("The Pi RPC process launch cleanup is unknown.");
  }
  if (error.code === "path_invalid") {
    return piRpcFailure(
      "invalid_request",
      "The Pi RPC process launch authority is invalid.",
    );
  }
  return transportFailure("The Pi RPC process launch failed.");
};

const inputFailure = (error: NodeRuntimeError): PiRpcFailure =>
  error.code === "saturated"
    ? piRpcFailure("saturated", "The Pi RPC input channel is saturated.")
    : transportFailure("The Pi RPC input channel failed.");

const streamFailure = (): PiRpcFailure =>
  transportFailure("The Pi RPC output channel failed.");

const exitFailure = (): PiRpcFailure =>
  transportFailure("The managed Pi RPC process exit could not be observed.");

const shutdownFailure = (): PiRpcFailure =>
  cleanupFailure("The managed Pi RPC process cleanup is unknown.");

type ManagedPipedOrdinaryProcess = ManagedOrdinaryProcess & {
  readonly standardInput: ManagedProcessInput;
};

const requireOrdinaryPipedProcess = (
  process_: ManagedProcess,
): Effect.Effect<ManagedPipedOrdinaryProcess, PiRpcFailure> => {
  if (process_.control === "process" && process_.standardInput !== undefined) {
    return Effect.succeed({
      ...process_,
      standardInput: process_.standardInput,
    });
  }
  return Effect.fail(
    transportFailure(
      "The Pi RPC process manager exposed an invalid process authority.",
    ),
  );
};

const projectExit = (
  process_: ManagedPipedOrdinaryProcess,
): Effect.Effect<PiRpcProcessExit, PiRpcFailure> =>
  process_.exit.pipe(
    Effect.mapError(exitFailure),
    Effect.flatMap((exit) =>
      exit.state === "exited"
        ? Effect.succeed({ code: exit.code, signal: exit.signal })
        : Effect.fail(exitFailure()),
    ),
  );

const projectShutdown = (
  process_: ManagedPipedOrdinaryProcess,
): Effect.Effect<void, PiRpcFailure> =>
  process_.terminate.pipe(
    Effect.mapError(shutdownFailure),
    Effect.flatMap((outcome) =>
      outcome.state === "clean" ? Effect.void : Effect.fail(shutdownFailure()),
    ),
  );

const projectProcess = (
  process_: ManagedPipedOrdinaryProcess,
): PiRpcProcess => ({
  exit: projectExit(process_),
  shutdown: projectShutdown(process_),
  standardError: process_.standardError.pipe(Stream.mapError(streamFailure)),
  standardInput: {
    write: (bytes) =>
      process_.standardInput.write(bytes).pipe(Effect.mapError(inputFailure)),
  },
  standardOutput: process_.standardOutput.pipe(Stream.mapError(streamFailure)),
});

/**
 * The installed Pi RPC core acquires processes through this seam. The caller
 * supplies a private authorization whose exact normalized request the manager
 * revalidates before PREPARED can advance to START.
 */
export const acquireAuthorizedPiRpcProcess = Effect.fn(
  "PiRpcManagedProcess.acquire",
)(function* (input: {
  readonly authorization: PiRpcLaunchAuthorization;
  readonly manager: ProcessResourceManagerService;
}): Effect.fn.Return<PiRpcProcess, PiRpcFailure, Scope.Scope> {
  if (!hasAuthorizedSpawn(input.manager)) {
    return yield* Effect.fail(
      transportFailure(
        "The Pi RPC process manager does not expose private launch authority.",
      ),
    );
  }
  const managed = yield* input.manager[processResourceManagerAuthorizedSpawn](
    input.authorization.launchRequest,
    {
      piRpc: input.authorization,
    },
  ).pipe(Effect.mapError(launchFailure));
  const ordinary = yield* requireOrdinaryPipedProcess(managed).pipe(
    Effect.onError(() =>
      managed.control === "process"
        ? managed.terminate.pipe(Effect.ignore)
        : Effect.void,
    ),
  );
  return projectProcess(ordinary);
});
