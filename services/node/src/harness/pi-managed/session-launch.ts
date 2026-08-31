/* eslint-disable max-lines-per-function, max-params */
import { createHash } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import type {
  ManagedPiWorkerCommand,
  ManagedPiWorkerEvent,
} from "@maiaos/agent-harness/managed-worker/protocol";
import { Deferred, Effect, Queue, type Scope, Stream } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors.js";
import type {
  ManagedOrdinaryProcess,
  ProcessCleanupOutcome,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
} from "../../runtime/process/resource/contract.js";

export const MANAGED_PI_EXECUTABLE_VERSION = "managed-pi-worker/1";
export const MANAGED_PI_MAXIMUM_WALL_TIME_MS = 4 * 60 * 1000;

const processPolicy = Object.freeze({
  limits: {
    maximumCpuTimeMilliseconds: 30 * 60 * 1000,
    maximumMemoryBytes: 1024 * 1024 * 1024,
    maximumProcessCount: 16,
    maximumWallTimeMilliseconds: MANAGED_PI_MAXIMUM_WALL_TIME_MS,
  },
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 1024 * 1024,
  },
} as const);

const transportError = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("transport_failed", message);
const protocolError = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("frame_invalid", message);

const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex").slice(0, 48);

export const managedPiRuntimeIdentity = (sessionId: string) => ({
  runtimeSessionId: sessionId,
  runtimeThreadId: sessionId,
});

export const resolveManagedPiWorkerEntry = Effect.fn(
  "ManagedPi.resolveWorkerEntry",
)(function* (): Effect.fn.Return<string, NodeRuntimeError> {
  return yield* Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "path_invalid",
        "The packaged managed Pi worker entry is unavailable.",
      ),
    try: async () => {
      const resolver: unknown = Reflect.get(import.meta, "resolve");
      if (typeof resolver !== "function") {
        throw new TypeError("module resolution unavailable");
      }
      const resolved: unknown = Reflect.apply(resolver, import.meta, [
        "@maiaos/agent-harness/managed-worker",
      ]);
      if (typeof resolved !== "string") {
        throw new TypeError("invalid worker resolution");
      }
      const entry = fileURLToPath(resolved);
      const canonical = await realpath(entry);
      if (!isAbsolute(canonical)) throw new TypeError("non-absolute worker");
      const metadata = await lstat(canonical);
      if (!metadata.isFile() || metadata.isSymbolicLink()) {
        throw new TypeError("invalid worker entry");
      }
      return canonical;
    },
  });
});

const assertPrivateDirectory = async (path: string): Promise<void> => {
  const metadata = await lstat(path);
  if (
    !metadata.isDirectory() ||
    metadata.isSymbolicLink() ||
    (metadata.mode & 0o077) !== 0 ||
    (await realpath(path)) !== path ||
    (process.getuid?.() !== undefined && metadata.uid !== process.getuid())
  ) {
    throw new TypeError("invalid private directory");
  }
};

const ensurePrivateDirectory = async (path: string): Promise<void> => {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  await assertPrivateDirectory(path);
};

export const prepareManagedPiAgentDirectory = Effect.fn(
  "ManagedPi.prepareAgentDirectory",
)(function* (
  nodePrivateRoot: string,
  sessionId: string,
): Effect.fn.Return<string, NodeRuntimeError> {
  return yield* Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "path_invalid",
        "The managed Pi node-private agent directory is invalid.",
      ),
    try: async () => {
      if (!isAbsolute(nodePrivateRoot)) throw new TypeError("relative root");
      await assertPrivateDirectory(nodePrivateRoot);
      const harness = join(nodePrivateRoot, "harness");
      const managed = join(harness, "pi-managed");
      const agents = join(managed, "agents");
      const agent = join(agents, digest(sessionId));
      await [harness, managed, agents, agent].reduce(
        (previous, directory) =>
          previous.then(async () => ensurePrivateDirectory(directory)),
        Promise.resolve(),
      );
      return agent;
    },
  });
});

export const managedPiLaunchRequest = (input: {
  readonly commandId: string;
  readonly entryPath: string;
  readonly sessionId: string;
  readonly workingDirectory: string;
  readonly workspaceId: string;
}): ProcessResourceLaunchRequest => ({
  arguments_: [input.entryPath],
  environment: { ["LANG"]: "C", ["LC_ALL"]: "C" },
  executable: process.execPath,
  limits: processPolicy.limits,
  owner: {
    commandId: input.commandId,
    kind: "pi-managed-session",
    sessionId: input.sessionId,
    workspaceId: input.workspaceId,
  },
  standardInput: "pipe",
  streamLimits: processPolicy.streamLimits,
  workingDirectory: input.workingDirectory,
});

type PendingRequest = {
  acceptedEvents: number;
  readonly events: Queue.Queue<ManagedPiWorkerEvent>;
  readonly maximumEvents: number;
};

export type ManagedPiWorkerRequest = {
  readonly close: Effect.Effect<void>;
  readonly next: Effect.Effect<ManagedPiWorkerEvent, NodeRuntimeError>;
};

export type ManagedPiWorkerSession = {
  readonly cleanup: Effect.Effect<ProcessCleanupOutcome, NodeRuntimeError>;
  readonly failure: Effect.Effect<never, NodeRuntimeError>;
  readonly openRequest: (
    command: ManagedPiWorkerCommand,
  ) => Effect.Effect<ManagedPiWorkerRequest, NodeRuntimeError>;
  readonly process: ManagedOrdinaryProcess;
};

const requireOrdinaryProcess = (process_: unknown): ManagedOrdinaryProcess => {
  const candidate = process_ as Partial<ManagedOrdinaryProcess>;
  if (
    candidate.control !== "process" ||
    candidate.standardInput === undefined
  ) {
    throw transportError("The managed Pi worker did not expose piped input.");
  }
  return candidate as ManagedOrdinaryProcess;
};

const signalFailure = (
  failure: Deferred.Deferred<never, NodeRuntimeError>,
  error: NodeRuntimeError,
) => Deferred.fail(failure, error).pipe(Effect.asVoid);

const decoderFailure = (error: unknown): NodeRuntimeError =>
  error instanceof Error && "code" in error
    ? (error as NodeRuntimeError)
    : protocolError("The managed Pi worker output is invalid.");

type EventDecoder = {
  readonly accept: (chunk: Uint8Array) => readonly ManagedPiWorkerEvent[];
  readonly finish: () => void;
};

const consumeStandardOutput = Effect.fn("ManagedPi.consumeStdout")(function* (
  process_: ManagedOrdinaryProcess,
  pending: Map<string, PendingRequest>,
  failure: Deferred.Deferred<never, NodeRuntimeError>,
  decoder: EventDecoder,
) {
  const outcome = yield* Effect.result(
    Stream.runForEach(process_.standardOutput, (chunk) =>
      Effect.try({
        catch: decoderFailure,
        try: () => decoder.accept(chunk),
      }).pipe(
        Effect.flatMap((events) =>
          Effect.forEach(
            events,
            (event) => {
              const requestId =
                "requestId" in event ? event.requestId : undefined;
              const request =
                requestId === undefined ? undefined : pending.get(requestId);
              if (request === undefined) {
                return Effect.fail(
                  protocolError(
                    "The managed Pi worker emitted an event for no live request.",
                  ),
                );
              }
              request.acceptedEvents += 1;
              if (request.acceptedEvents > request.maximumEvents) {
                return Effect.fail(
                  protocolError(
                    "The managed Pi worker emitted too many events for one request.",
                  ),
                );
              }
              return Queue.offer(request.events, event).pipe(
                Effect.flatMap((accepted) =>
                  accepted
                    ? Effect.void
                    : Effect.fail(
                        protocolError(
                          "The managed Pi worker request event queue overflowed.",
                        ),
                      ),
                ),
              );
            },
            { discard: true },
          ),
        ),
      ),
    ).pipe(
      Effect.andThen(
        Effect.try({
          catch: decoderFailure,
          try: () => {
            decoder.finish();
          },
        }),
      ),
    ),
  );
  if (outcome._tag === "Failure") {
    yield* signalFailure(failure, outcome.failure);
  }
});

const drainStandardError = (process_: ManagedOrdinaryProcess) =>
  Stream.runForEach(process_.standardError, () => Effect.void).pipe(
    Effect.catch(() => Effect.void),
  );

const watchExit = Effect.fn("ManagedPi.watchExit")(function* (
  process_: ManagedOrdinaryProcess,
  failure: Deferred.Deferred<never, NodeRuntimeError>,
) {
  const exit = yield* Effect.result(process_.exit);
  const message =
    exit._tag === "Success" && exit.success.state === "exited"
      ? "The managed Pi worker exited."
      : "The managed Pi worker process failed.";
  yield* signalFailure(failure, transportError(message));
});

const closeProcess = (process_: ManagedOrdinaryProcess) =>
  Effect.gen(function* () {
    if (process_.standardInput !== undefined) {
      yield* Effect.result(process_.standardInput.close);
    }
    return yield* process_.terminate;
  });

export const acquireManagedPiWorkerSession = Effect.fn(
  "ManagedPi.acquireWorker",
)(function* (input: {
  readonly commandId: string;
  readonly manager: ProcessResourceManagerService;
  readonly sessionId: string;
  readonly workingDirectory: string;
  readonly workspaceId: string;
}): Effect.fn.Return<ManagedPiWorkerSession, NodeRuntimeError, Scope.Scope> {
  const entryPath = yield* resolveManagedPiWorkerEntry();
  const spawned = yield* input.manager.spawn(
    managedPiLaunchRequest({ ...input, entryPath }),
  );
  const process_ = yield* Effect.try({
    catch: (error) =>
      error instanceof Error && "code" in error
        ? (error as NodeRuntimeError)
        : transportError("The managed Pi worker launch was invalid."),
    try: () => requireOrdinaryProcess(spawned),
  });
  const decoderModule = yield* Effect.tryPromise({
    catch: () =>
      protocolError("The managed Pi protocol decoder is unavailable."),
    try: () => import("./jsonl.js"),
  });
  const pending = new Map<string, PendingRequest>();
  const cleanup = yield* Deferred.make<
    ProcessCleanupOutcome,
    NodeRuntimeError
  >();
  const failure = yield* Deferred.make<never, NodeRuntimeError>();
  yield* consumeStandardOutput(
    process_,
    pending,
    failure,
    new decoderModule.ManagedPiWorkerEventDecoder(),
  ).pipe(Effect.forkScoped);
  yield* drainStandardError(process_).pipe(Effect.forkScoped);
  yield* watchExit(process_, failure).pipe(Effect.forkScoped);
  yield* Effect.addFinalizer(() =>
    closeProcess(process_).pipe(
      Effect.matchEffect({
        onFailure: (error) => Deferred.fail(cleanup, error),
        onSuccess: (outcome) => Deferred.succeed(cleanup, outcome),
      }),
      Effect.asVoid,
    ),
  );

  const openRequest = Effect.fn("ManagedPi.openRequest")(function* (
    command: ManagedPiWorkerCommand,
  ): Effect.fn.Return<ManagedPiWorkerRequest, NodeRuntimeError> {
    if (pending.has(command.requestId)) {
      return yield* Effect.fail(
        protocolError("The managed Pi request id is already live."),
      );
    }
    const maximumEvents = command.type === "prompt" ? 2 : 1;
    const events = yield* Queue.dropping<ManagedPiWorkerEvent>(maximumEvents);
    pending.set(command.requestId, {
      acceptedEvents: 0,
      events,
      maximumEvents,
    });
    const encoded = yield* Effect.tryPromise({
      catch: (error) =>
        makeNodeRuntimeError(
          "frame_too_large",
          error instanceof Error
            ? error.message
            : "The managed Pi worker command is invalid.",
        ),
      try: async () => {
        const { encodeManagedPiWorkerCommand } =
          await import("@maiaos/agent-harness/managed-worker/protocol");
        return Buffer.from(encodeManagedPiWorkerCommand(command), "utf8");
      },
    }).pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          pending.delete(command.requestId);
        }),
      ),
    );
    const standardInput = process_.standardInput;
    if (standardInput === undefined) {
      pending.delete(command.requestId);
      return yield* Effect.fail(transportError("Managed Pi input is closed."));
    }
    yield* standardInput.write(encoded).pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          pending.delete(command.requestId);
        }),
      ),
    );
    return {
      close: Effect.sync(() => {
        if (pending.get(command.requestId)?.events === events) {
          pending.delete(command.requestId);
        }
      }).pipe(Effect.andThen(Queue.shutdown(events))),
      next: Effect.raceFirst(Queue.take(events), Deferred.await(failure)),
    };
  });

  return {
    cleanup: Deferred.await(cleanup),
    failure: Deferred.await(failure),
    openRequest,
    process: process_,
  };
});
