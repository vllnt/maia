import { createHash } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type {
  ManagedPiWorkerCommand,
  ManagedPiWorkerEvent,
} from "@maiaos/agent/managed-worker/protocol";
import {
  Deferred,
  Effect,
  Exit,
  Queue,
  Scope,
  Semaphore,
  Stream,
} from "effect";

import {
  type AgentPermissionDatabaseOperations,
  type AgentWorkerReadBinding,
  makeAgentWorkerOperationReceiver,
} from "../../agent/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  hasAuthorizedSpawn,
  type ManagedOrdinaryProcess,
  type ProcessCleanupOutcome,
  type ProcessResourceLaunchRequest,
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerService,
  processResourcePolicy,
} from "../../runtime/process/resource/contract/index.js";
import type * as Launch from "../../runtime/process/resource/launch/index.js";
import type {
  ManagedPiWorkerReleaseIdentity,
  ResolvedManagedPiWorkerArtifact,
} from "../../runtime/process/resource/launch/index.js";

import type { ManagedPiWorkerOutput } from "./jsonl.js";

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
    maximumPendingOutputBytes: processResourcePolicy.maximumPendingOutputBytes,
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

const artifactUnavailable = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "path_invalid",
    "The packaged managed Pi worker artifact is unavailable.",
  );

type ArtifactModule = typeof Launch;

const loadArtifactModule = Effect.tryPromise({
  catch: artifactUnavailable,
  try: async () => import("../../runtime/process/resource/launch/index.js"),
});

/**
 * The refusal a person reads: the group-writable package names the chmod
 * that fixes it, with the bundled Skills CLI's folders the same umask left
 * writable; a missing, unreadable or changed package keeps its own message;
 * any other cause stays generic.
 */
const refusalOf = Effect.fnUntraced(function* (
  launch: ArtifactModule,
  error: unknown,
  paths: {
    /** The worker entry the check read. */
    readonly entry: string;
    /** The entry a caller named, or this module: it names the restore step. */
    readonly selected: string;
    readonly skillsFrom: string;
  },
) {
  const folder = launch.writablePackageFolder(error, paths.entry);
  if (folder !== undefined) {
    const skills = yield* launch
      .skillsPackageFolders(paths.skillsFrom)
      .pipe(Effect.provide(NodeFileSystem.layer));
    return launch.writablePackagesRefusal([folder, ...skills]);
  }
  const named = launch.managedPiWorkerArtifactAccessError(
    error,
    paths.selected,
  );
  return named instanceof NodeRuntimeError && named.code === "path_invalid"
    ? named
    : artifactUnavailable();
});

export const resolveManagedPiWorkerArtifact = Effect.fn(
  "ManagedPi.resolveWorkerArtifact",
)(function* (
  expectedRelease?: ManagedPiWorkerReleaseIdentity,
  entryPath?: string,
  /** The Node module the bundled Skills CLI resolves from; tests point it at a stand-in install. */
  skillsFrom: string = fileURLToPath(import.meta.url),
): Effect.fn.Return<ResolvedManagedPiWorkerArtifact, NodeRuntimeError> {
  const launch = yield* loadArtifactModule;
  const entry =
    entryPath ??
    fileURLToPath(import.meta.resolve("@maiaos/agent/managed-worker"));
  const release = expectedRelease === undefined ? {} : { expectedRelease };
  return yield* Effect.try({
    catch: (error) => error,
    try: () =>
      launch.inspectManagedPiWorkerArtifact({ entryPath: entry, ...release }),
  }).pipe(
    Effect.catch((error) =>
      refusalOf(launch, error, {
        entry,
        selected: entryPath ?? fileURLToPath(import.meta.url),
        skillsFrom,
      }).pipe(Effect.flatMap(Effect.fail)),
    ),
  );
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
  readonly interpreterPath?: string;
  readonly sessionId: string;
  readonly workingDirectory: string;
  readonly workspaceId: string;
}): ProcessResourceLaunchRequest & {
  readonly owner: {
    readonly commandId: string;
    readonly kind: "pi-managed-session";
    readonly sessionId: string;
    readonly workspaceId: string;
  };
} => ({
  arguments_: [input.entryPath],
  environment: { ["LANG"]: "C", ["LC_ALL"]: "C" },
  executable: input.interpreterPath ?? process.execPath,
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
  readonly accept: (chunk: Uint8Array) => readonly ManagedPiWorkerOutput[];
  readonly finish: () => void;
};

export type ManagedPiWorkerReadAuthority = {
  readonly binding: AgentWorkerReadBinding;
  readonly database: Pick<
    AgentPermissionDatabaseOperations,
    "dispatchAgentSessionShow"
  >;
};

type WorkerTransportState = {
  readonly cleanup: Deferred.Deferred<ProcessCleanupOutcome, NodeRuntimeError>;
  readonly decoder: EventDecoder;
  readonly failure: Deferred.Deferred<never, NodeRuntimeError>;
  readonly inputPermit: Semaphore.Semaphore;
  readonly operations?: AwaitedReceiver;
  readonly operationScope: Scope.Closeable;
  readonly pending: Map<string, PendingRequest>;
  readonly process: ManagedOrdinaryProcess;
};

type AwaitedReceiver = Effect.Success<
  ReturnType<typeof makeAgentWorkerOperationReceiver>
>;

const dispatchWorkerOperation = Effect.fn("ManagedPi.dispatchOperation")(
  function* (
    state: WorkerTransportState,
    event: Exclude<ManagedPiWorkerOutput, ManagedPiWorkerEvent>,
  ) {
    if (yield* Deferred.isDone(state.failure))
      return yield* Deferred.await(state.failure);
    if (state.operations === undefined) {
      return yield* Effect.fail(
        protocolError("The managed Pi worker has no read authority."),
      );
    }
    const response = yield* state.operations.dispatch(JSON.stringify(event));
    const bytes = Buffer.from(`${JSON.stringify(response)}\n`, "utf8");
    const input = state.process.standardInput;
    if (input === undefined)
      return yield* Effect.fail(transportError("Managed Pi input is closed."));
    // One frame owns stdin across all chunks; ordinary commands cannot interleave.
    yield* Effect.forEach(
      Array.from(
        { length: Math.ceil(bytes.byteLength / (16 * 1024)) },
        (_, index) => index * 16 * 1024,
      ),
      (offset) => input.write(bytes.subarray(offset, offset + 16 * 1024)),
      { discard: true },
    ).pipe(state.inputPermit.withPermit);
  },
  (effect, state) =>
    Effect.raceFirst(effect, Deferred.await(state.failure)).pipe(
      Effect.timeoutOrElse({
        duration: "5 seconds",
        orElse: () =>
          Effect.fail(
            transportError("The managed Pi worker read deadline expired."),
          ),
      }),
    ),
);

const requirePendingRequest = (
  state: WorkerTransportState,
  event: ManagedPiWorkerEvent,
): Effect.Effect<PendingRequest, NodeRuntimeError> => {
  const requestId = "requestId" in event ? event.requestId : undefined;
  const request =
    requestId === undefined ? undefined : state.pending.get(requestId);
  return request === undefined
    ? Effect.fail(
        protocolError(
          "The managed Pi worker emitted an event for no live request.",
        ),
      )
    : Effect.succeed(request);
};

const routeWorkerEvent = Effect.fn("ManagedPi.routeEvent")(function* (
  state: WorkerTransportState,
  event: ManagedPiWorkerOutput,
) {
  if ("schemaVersion" in event)
    return yield* dispatchWorkerOperation(state, event);
  const request = yield* requirePendingRequest(state, event);
  request.acceptedEvents += 1;
  if (request.acceptedEvents > request.maximumEvents) {
    return yield* Effect.fail(
      protocolError(
        "The managed Pi worker emitted too many events for one request.",
      ),
    );
  }
  const accepted = yield* Queue.offer(request.events, event);
  if (!accepted) {
    return yield* Effect.fail(
      protocolError("The managed Pi worker request event queue overflowed."),
    );
  }
});

const decodeWorkerChunk = (state: WorkerTransportState, chunk: Uint8Array) =>
  Effect.try({
    catch: decoderFailure,
    try: () => state.decoder.accept(chunk),
  }).pipe(
    Effect.flatMap((events) =>
      Effect.forEach(events, (event) => routeWorkerEvent(state, event), {
        discard: true,
      }),
    ),
  );

const finishDecoder = (state: WorkerTransportState) =>
  Effect.try({
    catch: decoderFailure,
    try: () => {
      state.decoder.finish();
    },
  });

const consumeStandardOutput = Effect.fn("ManagedPi.consumeStdout")(function* (
  state: WorkerTransportState,
) {
  const outcome = yield* Effect.result(
    Stream.runForEach(state.process.standardOutput, (chunk) =>
      decodeWorkerChunk(state, chunk),
    ).pipe(Effect.andThen(finishDecoder(state))),
  );
  yield* signalFailure(
    state.failure,
    outcome._tag === "Failure"
      ? outcome.failure
      : transportError("The managed Pi worker stdout closed."),
  );
});

const drainStandardError = (process_: ManagedOrdinaryProcess) =>
  Stream.runForEach(process_.standardError, () => Effect.void).pipe(
    Effect.catch(() => Effect.void),
  );

const watchExit = Effect.fn("ManagedPi.watchExit")(function* (
  state: WorkerTransportState,
) {
  const exit = yield* Effect.result(state.process.exit);
  const message =
    exit._tag === "Success" && exit.success.state === "exited"
      ? "The managed Pi worker exited."
      : "The managed Pi worker process failed.";
  yield* signalFailure(state.failure, transportError(message));
});

const closeProcess = (process_: ManagedOrdinaryProcess) =>
  Effect.gen(function* () {
    if (process_.standardInput !== undefined) {
      yield* Effect.result(process_.standardInput.close);
    }
    return yield* process_.terminate;
  });

type AcquireWorkerProcessInput = {
  readonly artifact: ResolvedManagedPiWorkerArtifact;
  readonly commandId: string;
  readonly manager: ProcessResourceManagerService;
  readonly sessionId: string;
  readonly workingDirectory: string;
  readonly workspaceId: string;
};

const acquireWorkerProcess = Effect.fn("ManagedPi.acquireProcess")(function* (
  input: AcquireWorkerProcessInput,
) {
  if (!hasAuthorizedSpawn(input.manager)) {
    return yield* Effect.fail(
      transportError(
        "The managed Pi process manager does not expose private launch authority.",
      ),
    );
  }
  const launchRequest = managedPiLaunchRequest({
    ...input,
    entryPath: input.artifact.entryPath,
    interpreterPath: input.artifact.interpreterPath,
  });
  const spawned = yield* input.manager[processResourceManagerAuthorizedSpawn](
    launchRequest,
    {
      managedPi: { artifact: input.artifact, launchRequest },
    },
  );
  return yield* Effect.try({
    catch: (error) =>
      error instanceof Error && "code" in error
        ? (error as NodeRuntimeError)
        : transportError("The managed Pi worker launch was invalid."),
    try: () => requireOrdinaryProcess(spawned),
  });
});

const loadEventDecoder = () =>
  Effect.tryPromise({
    catch: () =>
      protocolError("The managed Pi protocol decoder is unavailable."),
    try: async () => {
      const module = await import("./jsonl.js");
      return new module.ManagedPiWorkerEventDecoder();
    },
  });

const makeTransportState = Effect.fn("ManagedPi.makeTransport")(function* (
  process_: ManagedOrdinaryProcess,
  authority?: ManagedPiWorkerReadAuthority,
) {
  const operationScope = yield* Scope.make();
  const operations =
    authority === undefined
      ? undefined
      : yield* makeAgentWorkerOperationReceiver(
          authority.database,
          authority.binding,
        ).pipe(Scope.provide(operationScope));
  return {
    ...(operations === undefined ? {} : { operations }),
    cleanup: yield* Deferred.make<ProcessCleanupOutcome, NodeRuntimeError>(),
    decoder: yield* loadEventDecoder(),
    failure: yield* Deferred.make<never, NodeRuntimeError>(),
    inputPermit: yield* Semaphore.make(1),
    operationScope,
    pending: new Map<string, PendingRequest>(),
    process: process_,
  } satisfies WorkerTransportState;
});

const settleCleanup = (state: WorkerTransportState) =>
  signalFailure(
    state.failure,
    transportError("The managed Pi worker owner closed."),
  ).pipe(
    Effect.andThen(Scope.close(state.operationScope, Exit.void)),
    Effect.andThen(closeProcess(state.process)),
    Effect.matchEffect({
      onFailure: (error) => Deferred.fail(state.cleanup, error),
      onSuccess: (outcome) => Deferred.succeed(state.cleanup, outcome),
    }),
    Effect.asVoid,
  );

const superviseTransport = Effect.fn("ManagedPi.supervise")(function* (
  state: WorkerTransportState,
) {
  yield* consumeStandardOutput(state).pipe(Effect.forkScoped);
  yield* drainStandardError(state.process).pipe(Effect.forkScoped);
  yield* watchExit(state).pipe(Effect.forkScoped);
  yield* Effect.addFinalizer(() => settleCleanup(state));
});

const removeLiveRequest = (
  state: WorkerTransportState,
  command: ManagedPiWorkerCommand,
  events: Queue.Queue<ManagedPiWorkerEvent>,
) =>
  Effect.sync(() => {
    if (state.pending.get(command.requestId)?.events === events) {
      state.pending.delete(command.requestId);
    }
  });

const registerRequest = Effect.fn("ManagedPi.registerRequest")(function* (
  state: WorkerTransportState,
  command: ManagedPiWorkerCommand,
) {
  if (state.pending.has(command.requestId)) {
    return yield* Effect.fail(
      protocolError("The managed Pi request id is already live."),
    );
  }
  const maximumEvents = command.type === "prompt" ? 2 : 1;
  const events = yield* Queue.dropping<ManagedPiWorkerEvent>(maximumEvents);
  state.pending.set(command.requestId, {
    acceptedEvents: 0,
    events,
    maximumEvents,
  });
  return events;
});

const encodeWorkerCommand = (command: ManagedPiWorkerCommand) =>
  Effect.tryPromise({
    catch: (error) =>
      makeNodeRuntimeError(
        "frame_too_large",
        error instanceof Error
          ? error.message
          : "The managed Pi worker command is invalid.",
      ),
    try: async () => {
      const { encodeManagedPiWorkerCommand } =
        await import("@maiaos/agent/managed-worker/protocol");
      return Buffer.from(encodeManagedPiWorkerCommand(command), "utf8");
    },
  });

const writeWorkerCommand = (
  state: WorkerTransportState,
  command: ManagedPiWorkerCommand,
  events: Queue.Queue<ManagedPiWorkerEvent>,
) => {
  const onError = () => removeLiveRequest(state, command, events);
  return encodeWorkerCommand(command).pipe(
    Effect.flatMap((encoded) => {
      const standardInput = state.process.standardInput;
      return standardInput === undefined
        ? Effect.fail(transportError("Managed Pi input is closed."))
        : standardInput.write(encoded);
    }),
    Effect.onError(onError),
    state.inputPermit.withPermit,
  );
};

const openWorkerRequest = Effect.fn("ManagedPi.openRequest")(function* (
  state: WorkerTransportState,
  command: ManagedPiWorkerCommand,
) {
  if (yield* Deferred.isDone(state.failure))
    return yield* Deferred.await(state.failure);
  const events = yield* registerRequest(state, command);
  yield* Effect.raceFirst(
    writeWorkerCommand(state, command, events),
    Deferred.await(state.failure),
  ).pipe(Effect.onError(() => removeLiveRequest(state, command, events)));
  return {
    close: removeLiveRequest(state, command, events).pipe(
      Effect.andThen(Queue.shutdown(events)),
    ),
    next: Effect.raceFirst(Queue.take(events), Deferred.await(state.failure)),
  } satisfies ManagedPiWorkerRequest;
});

const detachReadAuthority = (authority?: ManagedPiWorkerReadAuthority) =>
  authority === undefined
    ? undefined
    : {
        binding: {
          ...authority.binding,
          definitionRef: { ...authority.binding.definitionRef },
        },
        database: authority.database,
      };

export const acquireManagedPiWorkerSession = Effect.fn(
  "ManagedPi.acquireWorker",
)(function* (
  input: AcquireWorkerProcessInput & {
    readonly readAuthority?: ManagedPiWorkerReadAuthority;
  },
): Effect.fn.Return<ManagedPiWorkerSession, NodeRuntimeError, Scope.Scope> {
  const authority = detachReadAuthority(input.readAuthority);
  if (
    authority !== undefined &&
    (authority.binding.sessionId !== input.sessionId ||
      authority.binding.workspaceId !== input.workspaceId)
  )
    return yield* Effect.fail(
      protocolError(
        "The managed Pi read owner does not match the process owner.",
      ),
    );
  const state = yield* acquireWorkerProcess(input).pipe(
    Effect.flatMap((process_) => makeTransportState(process_, authority)),
  );
  yield* superviseTransport(state);
  return {
    cleanup: Deferred.await(state.cleanup),
    failure: Deferred.await(state.failure),
    openRequest: (command) => openWorkerRequest(state, command),
    process: state.process,
  };
});
