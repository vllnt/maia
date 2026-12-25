import { Cause, Effect, Schema, type Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  type ProcessResourceManagerService,
  type ProcessResourceOwner,
  processResourcePolicy,
} from "../../../runtime/process/resource/contract/index.js";

import type { CodexJsonLineTransport } from "./json-line-transport.js";
import {
  type CodexJsonRecordDisposition,
  type CodexJsonRouteRegistration,
  CodexProbeFailure,
  type CodexProbeFailureReason,
  type CodexTransportFailureReason,
  noOperation,
} from "./json-route.js";
import { codexProbePolicy } from "./policy.js";
import {
  type CodexCommand,
  type CodexHandshakeResult,
  type CodexOwnedProcess,
  codexProbeEnvironment,
  type CodexProcessOwner,
  makeCleanupFailureHandler,
  ProcessObserver,
  releaseOwned,
} from "./process-owner.js";
import {
  codexInitializeRequest,
  codexPostInitializeRecords,
  parseCodexExecutableVersion,
  parseCodexInitializeResponse,
  requireCodexAccountReadResponse,
} from "./protocol.js";
import { makeCodexTransport } from "./supervise.js";

const codexResourceLimits = {
  maximumCpuTimeMilliseconds: 60 * 60 * 1000,
  maximumMemoryBytes: 2 * 1024 * 1024 * 1024,
  maximumProcessCount: 64,
  maximumWallTimeMilliseconds: 65 * 60 * 1000,
} as const;

const codexStreamLimits = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 64 * 1024,
  maximumPendingOutputBytes: processResourcePolicy.maximumPendingOutputBytes,
} as const;

const codexLaunchRequest = (
  command: CodexCommand,
  owner: CodexProcessOwner,
) => ({
  arguments_: [
    ...command.prefixArguments,
    "app-server",
    "--stdio",
    "--disable",
    "plugins",
    "--disable",
    "apps",
  ],
  environment: codexProbeEnvironment(),
  executable: command.executable,
  limits: codexResourceLimits,
  owner,
  standardInput: "pipe" as const,
  streamLimits: codexStreamLimits,
  workingDirectory: command.workingDirectory,
});

const acquireCodexAppServerProcess = Effect.fn(
  "CodexTransport.acquireAppServer",
)(function* (
  manager: ProcessResourceManagerService,
  command: CodexCommand,
  owner: CodexProcessOwner,
): Effect.fn.Return<CodexOwnedProcess, NodeRuntimeError, Scope.Scope> {
  const process_ = yield* manager.spawn(codexLaunchRequest(command, owner));
  if (process_.control !== "process") {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The Codex process received an invalid Terminal control authority.",
      ),
    );
  }
  const transport = yield* makeCodexTransport(process_);
  const owned: CodexOwnedProcess = {
    handleCleanupFailure: makeCleanupFailureHandler(command),
    process: process_,
    transport,
  };
  yield* Effect.addFinalizer(() => releaseOwned(owned).pipe(Effect.orDie));
  return owned;
});

export type CodexSessionOwner = ProcessResourceOwner & {
  readonly commandId: string;
  readonly kind: "codex-session";
  readonly sessionId: string;
  readonly workspaceId: string;
};

export type CodexSessionLaunch = {
  readonly arguments_: readonly string[];
  readonly environment: NodeJS.ProcessEnv;
  readonly executable: string;
  /** The tree's memory cap, which the Session's authority decides. */
  readonly maximumMemoryBytes: number;
  /** A Session's app-server, or a short-lived account probe. */
  readonly owner: CodexProcessOwner | CodexSessionOwner;
  readonly workingDirectory: string;
};

/** Session-lifetime bounds inside ADR-009's cooperative Codex tier. */
const codexSessionResourceLimits = {
  maximumCpuTimeMilliseconds: 12 * 60 * 60 * 1000,
  maximumProcessCount: 128,
  maximumWallTimeMilliseconds: 24 * 60 * 60 * 1000,
} as const;

const codexSessionLaunchRequest = (launch: CodexSessionLaunch) => ({
  arguments_: launch.arguments_,
  environment: launch.environment,
  executable: launch.executable,
  limits: {
    ...codexSessionResourceLimits,
    maximumMemoryBytes: launch.maximumMemoryBytes,
  },
  owner: launch.owner,
  standardInput: "pipe" as const,
  streamLimits: codexStreamLimits,
  workingDirectory: launch.workingDirectory,
});

/** Launches `codex app-server` for one Session through the authorized manager. */
export const acquireCodexSessionProcess = Effect.fn(
  "CodexTransport.acquireSession",
)(function* (
  manager: ProcessResourceManagerService,
  launch: CodexSessionLaunch,
): Effect.fn.Return<CodexOwnedProcess, NodeRuntimeError, Scope.Scope> {
  const process_ = yield* manager.spawn(codexSessionLaunchRequest(launch));
  if (process_.control !== "process") {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The Codex process received an invalid Terminal control authority.",
      ),
    );
  }
  const transport = yield* makeCodexTransport(process_);
  const owned: CodexOwnedProcess = {
    handleCleanupFailure: makeCleanupFailureHandler({
      executable: launch.executable,
      prefixArguments: [],
      workingDirectory: launch.workingDirectory,
    }),
    process: process_,
    transport,
  };
  yield* Effect.addFinalizer(() => releaseOwned(owned).pipe(Effect.orDie));
  return owned;
});

const withOwnedProcess = <TValue>(
  input: {
    readonly command: CodexCommand;
    readonly manager: ProcessResourceManagerService;
    readonly owner: CodexProcessOwner;
  },
  use: (owned: CodexOwnedProcess) => Effect.Effect<TValue, CodexProbeFailure>,
): Effect.Effect<TValue, CodexProbeFailure | NodeRuntimeError> =>
  Effect.scoped(
    acquireCodexAppServerProcess(
      input.manager,
      input.command,
      input.owner,
    ).pipe(Effect.flatMap(use)),
  ).pipe(
    // A cleanup defect sits beside the probe's own failure, which Effect also
    // turns into a defect once a finalizer dies; typed handlers would surface
    // the probe failure. An unknown process-tree cleanup must surface instead.
    Effect.catchCause((cause) => {
      const cleanupDefects = cause.reasons.filter(
        (reason) =>
          Cause.isDieReason(reason) &&
          !(reason.defect instanceof CodexProbeFailure),
      );
      return Effect.failCause(
        cleanupDefects.length > 0 ? Cause.fromReasons(cleanupDefects) : cause,
      );
    }),
  );

type CodexProbeResponse =
  | { readonly kind: "accountRead" }
  | { readonly kind: "initialize"; readonly value: CodexHandshakeResult };

const decodeProtocolResponse = (value: {
  readonly id: unknown;
}): CodexProbeResponse | undefined => {
  if (value.id === 1) {
    requireCodexAccountReadResponse(value);
    return { kind: "accountRead" };
  }
  if (value.id !== 0) return;
  const result = parseCodexInitializeResponse(value);
  const executableVersion = parseCodexExecutableVersion(result);
  if (executableVersion === undefined) {
    throw new CodexProbeFailure("protocol_invalid");
  }
  return {
    kind: "initialize",
    value: { ...result, executableVersion },
  };
};

const parseProtocolValue = (value: unknown): CodexProbeResponse | undefined => {
  if (typeof value !== "object" || value === null || !("id" in value)) {
    return;
  }
  try {
    return decodeProtocolResponse(value);
  } catch (error) {
    if (error instanceof CodexProbeFailure) throw error;
    if (Schema.isSchemaError(error)) {
      throw new CodexProbeFailure("protocol_invalid");
    }
    throw error;
  }
};

class HandshakeObserver {
  #initialize: CodexHandshakeResult | undefined;

  constructor(
    private readonly observer: ProcessObserver<CodexHandshakeResult>,
    private readonly maiaVersion: string,
    private readonly transport: CodexJsonLineTransport,
  ) {}

  start(): void {
    this.transport.write(codexInitializeRequest(this.maiaVersion));
  }

  onRecord(value: unknown): CodexJsonRecordDisposition {
    const response = parseProtocolValue(value);
    if (response?.kind === "initialize") {
      if (this.#initialize !== undefined) {
        throw new CodexProbeFailure("protocol_invalid");
      }
      this.#initialize = response.value;
      codexPostInitializeRecords.forEach((record) => {
        this.transport.write(record);
      });
    } else if (response?.kind === "accountRead") {
      if (this.#initialize === undefined) {
        throw new CodexProbeFailure("protocol_invalid");
      }
      this.observer.finish(Effect.succeed(this.#initialize));
    }
    return "consume";
  }
}

export const cleanupCodexOwnedProcess = (
  owned: CodexOwnedProcess,
): Effect.Effect<void> => releaseOwned(owned).pipe(Effect.orDie);

const probeFailureReason = (
  reason: CodexTransportFailureReason,
): CodexProbeFailureReason => {
  if (reason === "executable_not_found") return "executable_not_found";
  if (reason === "protocol_invalid" || reason === "output_limit_exceeded") {
    return "protocol_invalid";
  }
  return "handshake_failed";
};

const registerHandshakeRoute = (
  owned: CodexOwnedProcess,
  observer: ProcessObserver<CodexHandshakeResult>,
  handshake: HandshakeObserver,
): CodexJsonRouteRegistration =>
  owned.transport.register({
    maximumBytes: codexProbePolicy.maximumOutputBytes,
    maximumChunks: codexProbePolicy.maximumOutputChunks,
    maximumRecords: codexProbePolicy.maximumOutputRecords,
    onFailure: (failure) => {
      observer.finish(
        failure.pipe(
          Effect.mapError(
            (transportFailure) =>
              new CodexProbeFailure(
                probeFailureReason(transportFailure.reason),
              ),
          ),
        ),
      );
    },
    onRecord: (value) => handshake.onRecord(value),
    outputFailureReason: "protocol_invalid",
  });

const observeHandshake = (owned: CodexOwnedProcess, maiaVersion: string) =>
  Effect.callback<CodexHandshakeResult, CodexProbeFailure>((resume) => {
    let releaseRoute = noOperation;
    const observer = new ProcessObserver(resume, () => {
      releaseRoute();
    });
    const handshake = new HandshakeObserver(
      observer,
      maiaVersion,
      owned.transport,
    );
    const registration = registerHandshakeRoute(owned, observer, handshake);
    releaseRoute = registration.release;
    if (observer.settled) releaseRoute();
    handshake.start();
    return Effect.sync(releaseRoute).pipe(
      Effect.andThen(cleanupCodexOwnedProcess(owned)),
    );
  });

export const runCodexHandshake = (
  manager: ProcessResourceManagerService,
  command: CodexCommand,
  input: {
    readonly maiaVersion: string;
    readonly owner: CodexProcessOwner;
  },
) =>
  // Timed inside the process scope: the tree's release after the handshake,
  // up to the helper's cleanup wait, is not handshake time.
  withOwnedProcess({ command, manager, owner: input.owner }, (owned) =>
    observeHandshake(owned, input.maiaVersion).pipe(
      Effect.timeoutOrElse({
        duration: codexProbePolicy.handshakeDeadline,
        orElse: () => Effect.fail(new CodexProbeFailure("handshake_failed")),
      }),
      Effect.timed,
    ),
  );
