import { randomBytes } from "node:crypto";

import {
  Context,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Layer,
  Ref,
  Scope,
  Semaphore,
} from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import {
  type ProcessLaunchAuthorization,
  processResourcePolicy,
  type RegisteredProcessResourceLaunchRequest,
} from "../contract/index.js";

import {
  type NativeProcessHostArtifactExpectation,
  openNativeProcessHostArtifact,
} from "./artifact/index.js";
import type {
  NativeProcessHostBootstrap,
  NativeProcessHostTransport,
} from "./bootstrap/index.js";
import { NativeProcessHostConnection } from "./connection/index.js";
import type {
  NativeProcessHostAdapterService,
  NativeProcessHostAdoptedProcess,
  NativeProcessHostAdoption,
  NativeProcessHostLaunch,
  NativeProcessHostPrepared,
  NativeProcessHostProcess,
} from "./contract.js";
import {
  attachNativeProcessHost,
  type NativeProcessHostAttachment,
} from "./lease/index.js";
import { makeNativeProcessHostOutput } from "./observation/index.js";
import {
  encodeProcessHostMessage,
  isLinuxProcessHostTarget,
  PROCESS_HOST_NONCE_BYTES,
  type ProcessHostLaunchPayload,
  processHostMessageType,
} from "./protocol/index.js";
import { ProcessHostProtocolSequence } from "./sequence/index.js";

type AdmissionDisposition = "fenced" | "released" | "uncommitted";

type NativeProcessHostAdmission = {
  readonly fence: Effect.Effect<void>;
  readonly releaseClean: Effect.Effect<void>;
  readonly releaseUncommitted: Effect.Effect<void>;
};

type NativeProcessHostAdapterRuntime = {
  readonly admission?: Semaphore.Semaphore;
  readonly fibers: FiberSet.FiberSet;
  readonly options: NativeProcessHostAdapterOptions;
};

type PreparedConnection = {
  readonly connection: NativeProcessHostConnection;
  readonly permit: NativeProcessHostAdmission;
  readonly transport: NativeProcessHostTransport;
};

type ConnectionBuildInput = {
  /** The nonce and sequence of a launch an earlier Node made. */
  readonly continued?: {
    readonly nonce: Uint8Array;
    readonly sequence: ProcessHostProtocolSequence;
  };
  readonly permit: NativeProcessHostAdmission;
  readonly request: RegisteredProcessResourceLaunchRequest;
  readonly runtime: NativeProcessHostAdapterRuntime;
  readonly transport: NativeProcessHostTransport;
};

const validateAdapterTarget = (
  runtime: NativeProcessHostAdapterRuntime,
  input: NativeProcessHostLaunch,
): Effect.Effect<void, NodeRuntimeError> =>
  input.targetTriple === runtime.options.artifact.targetTriple
    ? Effect.void
    : Effect.fail(
        adapterError(
          "transport_failed",
          "The Maia native process-host target is not qualified.",
        ),
      );

/** The Linux helper alone listens for a Node to attach again. */
const validateLease = (
  input: NativeProcessHostLaunch,
): Effect.Effect<void, NodeRuntimeError> =>
  input.lease === undefined || isLinuxProcessHostTarget(input.targetTriple)
    ? Effect.void
    : Effect.fail(
        adapterError(
          "transport_failed",
          "The Maia native process-host lease needs a Linux helper.",
        ),
      );

export type NativeProcessHostAdapterOptions = {
  /** ProcessResourceManager passes its authority through the internal
   * composition. The standalone adapter retains its own hard bound. */
  readonly admissionAuthority?: "adapter" | "process_resource_manager";
  readonly artifact: NativeProcessHostArtifactExpectation;
  readonly bootstrap: NativeProcessHostBootstrap;
};

const adapterError = (
  code: "deadline_exceeded" | "saturated" | "transport_failed",
  message: string,
): NodeRuntimeError => makeNodeRuntimeError(code, message);

const releaseAdmissionIf = (
  admission: Semaphore.Semaphore,
  disposition: Ref.Ref<AdmissionDisposition>,
  predicate: (current: AdmissionDisposition) => boolean,
): Effect.Effect<void> =>
  Ref.modify(disposition, (current) => {
    const release = predicate(current) && current !== "released";
    return [release, release ? "released" : current];
  }).pipe(
    Effect.flatMap((release) =>
      release ? admission.release(1).pipe(Effect.asVoid) : Effect.void,
    ),
  );

const requireAdmission = Effect.fn("NativeProcessHostAdapter.admit")(function* (
  admission: Semaphore.Semaphore,
): Effect.fn.Return<NativeProcessHostAdmission, NodeRuntimeError> {
  const admitted = yield* admission.takeIfAvailable(1);
  if (!admitted) {
    return yield* Effect.fail(
      adapterError(
        "saturated",
        "The Maia native process-host capacity is exhausted.",
      ),
    );
  }
  const disposition = yield* Ref.make<AdmissionDisposition>("uncommitted");
  return {
    fence: Ref.update(disposition, (current) =>
      current === "uncommitted" ? "fenced" : current,
    ),
    releaseClean: releaseAdmissionIf(admission, disposition, () => true),
    releaseUncommitted: releaseAdmissionIf(
      admission,
      disposition,
      (current) => current === "uncommitted",
    ),
  };
});

const managerOwnedAdmission: NativeProcessHostAdmission = {
  fence: Effect.void,
  releaseClean: Effect.void,
  releaseUncommitted: Effect.void,
};

const admissionFor = (
  admission: Semaphore.Semaphore | undefined,
): Effect.Effect<NativeProcessHostAdmission, NodeRuntimeError> =>
  admission === undefined
    ? Effect.succeed(managerOwnedAdmission)
    : requireAdmission(admission);

const launchPayload = (
  request: RegisteredProcessResourceLaunchRequest,
  targetTriple: NativeProcessHostLaunch["targetTriple"],
  authorization?: ProcessLaunchAuthorization,
): ProcessHostLaunchPayload => ({
  arguments_: request.arguments_,
  environment: Object.fromEntries(
    Object.entries(request.environment).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  ),
  executable: request.executable,
  ...(request.interactiveTerminal === undefined
    ? {}
    : { interactiveTerminal: request.interactiveTerminal }),
  ...(authorization?.invocationAttachment === undefined
    ? {}
    : { invocationAttachment: "inherited-handle" as const }),
  limits: request.limits,
  selectedTier: request.selectedTier,
  standardInput: request.standardInput,
  streamLimits: request.streamLimits,
  targetTriple,
  workingDirectory: request.workingDirectory,
});

const launchDeadline = <TValue, TError>(
  effect: Effect.Effect<TValue, TError>,
  phase: "preparation" | "start",
): Effect.Effect<TValue, NodeRuntimeError | TError> =>
  effect.pipe(
    Effect.timeoutOrElse({
      duration: processResourcePolicy.launchAcknowledgementDeadline,
      orElse: () =>
        Effect.fail(
          adapterError(
            "deadline_exceeded",
            `The Maia native process host missed its ${phase} deadline.`,
          ),
        ),
    }),
  );

const validTreeId = (treeId: string): boolean =>
  treeId.length > 0 &&
  Buffer.byteLength(treeId, "utf8") <=
    processResourcePolicy.maximumIdentifierBytes &&
  !treeId.includes("\0");

const buildProcess = (
  connection: NativeProcessHostConnection,
  capabilityBitmap: bigint,
  treeId: string,
): NativeProcessHostProcess => ({
  capabilityBitmap,
  cleanup: connection.cleanup,
  exit: connection.exit,
  latestSnapshot: connection.latestSnapshot,
  ...(connection.lease === undefined ? {} : { lease: connection.lease }),
  recentSnapshots: connection.recentSnapshots,
  samplingDiagnostics: connection.samplingDiagnostics,
  ...(connection.standardInput === undefined
    ? {}
    : { standardInput: connection.standardInput }),
  standardError: connection.standardError,
  standardOutput: connection.standardOutput,
  ...(connection.terminalControl === undefined
    ? {}
    : { terminalControl: connection.terminalControl }),
  terminate: connection.terminate,
  treeId,
});

const buildConnection = Effect.fn("NativeProcessHostAdapter.buildConnection")(
  function* (input: ConnectionBuildInput) {
    const output = yield* makeNativeProcessHostOutput(
      input.request.streamLimits.maximumPendingOutputBytes,
      input.request.owner.kind === "interactive-terminal" ? "wait" : "fail",
    );
    const inputAdmission = yield* Semaphore.make(
      input.request.streamLimits.maximumPendingInputBytes,
    );
    const protocolAdmission = yield* Semaphore.make(1);
    const terminalAdmission = yield* Semaphore.make(1);
    return yield* NativeProcessHostConnection.make({
      fibers: input.runtime.fibers,
      inputAdmission,
      nonce: input.continued?.nonce ?? randomBytes(PROCESS_HOST_NONCE_BYTES),
      output,
      protocolAdmission,
      releaseAdmission: input.permit.releaseClean,
      request: input.request,
      ...(input.continued === undefined
        ? {}
        : { sequence: input.continued.sequence }),
      serializedInbound: input.runtime.admission === undefined,
      terminalAdmission,
      transport: input.transport,
    });
  },
);

/** Reads the helper's frames for the life of the scope, and cleans the connection up with it. */
const superviseConnection = Effect.fnUntraced(function* (
  runtime: NativeProcessHostAdapterRuntime,
  connection: NativeProcessHostConnection,
): Effect.fn.Return<void, never, Scope.Scope> {
  const reader = yield* FiberSet.run(runtime.fibers, connection.runReader);
  yield* Effect.addFinalizer(() => Fiber.interrupt(reader));
  yield* Effect.addFinalizer(() => connection.scopeCleanup);
});

const openBootstrapTransport = (
  runtime: NativeProcessHostAdapterRuntime,
  input: NativeProcessHostLaunch,
) =>
  Effect.acquireUseRelease(
    Scope.make("sequential"),
    (artifactScope) =>
      Scope.provide(artifactScope)(
        openNativeProcessHostArtifact(runtime.options.artifact),
      ).pipe(
        Effect.flatMap((artifact) =>
          runtime.options.bootstrap.open(artifact, input.request, {
            authorization: input.authorization,
            placement: input.placement,
          }),
        ),
      ),
    (artifactScope, exit) => Scope.close(artifactScope, exit),
  );

const prepareConnection = Effect.fnUntraced(function* (
  runtime: NativeProcessHostAdapterRuntime,
  input: NativeProcessHostLaunch,
): Effect.fn.Return<PreparedConnection, NodeRuntimeError, Scope.Scope> {
  yield* validateAdapterTarget(runtime, input);
  yield* validateLease(input);
  const permit = yield* admissionFor(runtime.admission);
  yield* Effect.addFinalizer(() => permit.releaseUncommitted);
  const transport = yield* openBootstrapTransport(runtime, input);
  const connection = yield* buildConnection({
    permit,
    request: input.request,
    runtime,
    transport,
  });
  yield* superviseConnection(runtime, connection);
  return { connection, permit, transport };
});

const sendLaunch = (
  connection: NativeProcessHostConnection,
  input: NativeProcessHostLaunch,
): Effect.Effect<void, NodeRuntimeError> =>
  connection.launch({
    body: launchPayload(input.request, input.targetTriple, input.authorization),
    type: processHostMessageType.launch,
  });

/** Adds where the helper keeps the tree, when its bootstrap can say. */
const withContainment = (
  prepared: NativeProcessHostPrepared,
  transport: NativeProcessHostTransport,
): Effect.Effect<NativeProcessHostPrepared> =>
  transport.containment === undefined
    ? Effect.succeed(prepared)
    : Effect.map(transport.containment, (containment) =>
        containment === undefined ? prepared : { ...prepared, containment },
      );

/** The id the Node gave the tree when it registered it, or a refusal for an invalid id. */
const registerTree = (
  register: NativeProcessHostLaunch["registerPrepared"],
  prepared: NativeProcessHostPrepared,
): Effect.Effect<string, NodeRuntimeError> =>
  Effect.flatMap(register(prepared), ({ treeId }) =>
    validTreeId(treeId)
      ? Effect.succeed(treeId)
      : Effect.fail(
          adapterError(
            "transport_failed",
            "The Maia native process-host registration is invalid.",
          ),
        ),
  );

const dispatchRegistered = Effect.fn("NativeProcessHostAdapter.dispatch")(
  function* (
    preparedConnection: PreparedConnection,
    input: NativeProcessHostLaunch,
  ): Effect.fn.Return<NativeProcessHostProcess, NodeRuntimeError> {
    const { connection, permit, transport } = preparedConnection;
    yield* permit.fence;
    yield* sendLaunch(connection, input);
    const prepared = yield* launchDeadline(connection.prepared, "preparation");
    const treeId = yield* registerTree(
      input.registerPrepared,
      yield* withContainment(prepared, transport),
    );
    if (input.lease !== undefined) yield* connection.sendLease(input.lease);
    yield* connection.sendStart;
    yield* launchDeadline(connection.started, "start");
    return buildProcess(connection, prepared.capabilityBitmap, treeId);
  },
);

const launchInScope = Effect.fnUntraced(function* (
  runtime: NativeProcessHostAdapterRuntime,
  input: NativeProcessHostLaunch,
): Effect.fn.Return<NativeProcessHostProcess, NodeRuntimeError, Scope.Scope> {
  const prepared = yield* prepareConnection(runtime, input);
  return yield* dispatchRegistered(prepared, input);
});

/**
 * The protocol state of the Terminal an adoption takes back. The qualified
 * Linux helper alone keeps a Terminal under a lease, so anything else fails
 * closed.
 */
const adoptedSequence = (
  runtime: NativeProcessHostAdapterRuntime,
  adoption: NativeProcessHostAdoption,
): Effect.Effect<ProcessHostProtocolSequence, NodeRuntimeError> => {
  const { nonce, prepared, request } = adoption;
  const terminal = request.interactiveTerminal;
  return terminal !== undefined &&
    prepared.targetTriple === runtime.options.artifact.targetTriple &&
    isLinuxProcessHostTarget(prepared.targetTriple) &&
    prepared.selectedTier === request.selectedTier
    ? Effect.succeed(
        ProcessHostProtocolSequence.adopted({
          capabilityBitmap: prepared.capabilityBitmap,
          nonce,
          selectedTier: prepared.selectedTier,
          targetTriple: prepared.targetTriple,
          terminal,
        }),
      )
    : Effect.fail(
        adapterError(
          "transport_failed",
          "The Maia native process-host adoption is not qualified.",
        ),
      );
};

/**
 * Tells the helper over the adopted connection to end its tree. The close
 * goes on when the frame cannot go out, as a launched helper's close does.
 */
const endAdoptedTree = (
  nonce: Uint8Array,
  write: NativeProcessHostTransport["write"],
): Effect.Effect<void> =>
  Effect.try({
    catch: () =>
      adapterError(
        "transport_failed",
        "The adopted native process host could not be told to end its tree.",
      ),
    try: () =>
      encodeProcessHostMessage(nonce, {
        body: "manager_scope_closed",
        type: processHostMessageType.terminate,
      }),
  }).pipe(Effect.flatMap(write), Effect.ignore);

type AttachedTransport = NativeProcessHostTransport & {
  readonly earlier: Pick<
    NativeProcessHostAdoptedProcess,
    "earlierOutputBytes" | "firstFrameIndex"
  >;
};

const earlierOutput = (
  attachment: NativeProcessHostAttachment,
): AttachedTransport["earlier"] => ({
  earlierOutputBytes:
    attachment.offsets.stdoutBytes + attachment.offsets.stderrBytes,
  firstFrameIndex: attachment.firstFrameIndex,
});

/**
 * The control connection to a helper that kept its tree, as the transport of
 * the adopted process. The helper's own process stays out of reach. A Terminal
 * this Node keeps again closes the connection, and the helper holds the tree
 * under its lease for a later Node. Any other close sends the helper a stop
 * frame at once and leaves the connection open until the fence closes it, so
 * the exit and cleanup of the tree reach this Node. It also carries the bytes
 * of output, of both streams, the helper wrote to earlier connections, and
 * the index of the first output frame it replays when it kept its tail.
 */
const attachedTransport = Effect.fnUntraced(function* (
  adoption: NativeProcessHostAdoption,
): Effect.fn.Return<AttachedTransport, NodeRuntimeError, Scope.Scope> {
  const socket = yield* Scope.fork(yield* Scope.Scope, "sequential");
  const attachment = yield* Scope.provide(socket)(
    attachNativeProcessHost({ nonce: adoption.nonce, token: adoption.token }),
  );
  const detach = Scope.close(socket, Exit.void);
  const kept = yield* Ref.make(false);
  return {
    abortHelper: detach,
    closeInput: Ref.get(kept).pipe(
      Effect.flatMap((isKept) =>
        isKept ? detach : endAdoptedTree(adoption.nonce, attachment.write),
      ),
    ),
    earlier: earlierOutput(attachment),
    exit: Effect.fail(
      adapterError(
        "transport_failed",
        "The exit of an adopted native process host is not observable.",
      ),
    ),
    keep: Ref.set(kept, true),
    read: attachment.read,
    write: attachment.write,
  };
});

const adoptInScope = Effect.fnUntraced(function* (
  runtime: NativeProcessHostAdapterRuntime,
  adoption: NativeProcessHostAdoption,
): Effect.fn.Return<
  NativeProcessHostAdoptedProcess,
  NodeRuntimeError,
  Scope.Scope
> {
  const sequence = yield* adoptedSequence(runtime, adoption);
  const permit = yield* admissionFor(runtime.admission);
  yield* Effect.addFinalizer(() => permit.releaseUncommitted);
  const transport = yield* attachedTransport(adoption);
  const connection = yield* buildConnection({
    continued: { nonce: adoption.nonce, sequence },
    permit,
    request: adoption.request,
    runtime,
    transport,
  });
  yield* superviseConnection(runtime, connection);
  const treeId = yield* registerTree(
    adoption.registerPrepared,
    adoption.prepared,
  );
  yield* permit.fence;
  return {
    ...buildProcess(connection, adoption.prepared.capabilityBitmap, treeId),
    ...transport.earlier,
  };
});

const closeProcessScope = <TValue, TError, TRequirements>(
  effect: Effect.Effect<TValue, TError, TRequirements>,
  scope: Scope.Closeable,
): Effect.Effect<TValue, TError, TRequirements> =>
  effect.pipe(Effect.onExit((exit) => Scope.close(scope, exit)));

// The manager owns the standalone spawn span and this child scope owns one
// standalone lifecycle span. Keep the internal resource phases untraced so
// their stack/span ancestry is not retained by long-lived finalizers.
const inLifecycleScope = Effect.fnUntraced(function* <
  TProcess extends NativeProcessHostProcess,
>(
  start: Effect.Effect<TProcess, NodeRuntimeError, Scope.Scope>,
): Effect.fn.Return<TProcess, NodeRuntimeError, Scope.Scope> {
  const parentScope = yield* Scope.Scope;
  const childScope = yield* Scope.fork(parentScope, "sequential");
  const process_ = yield* Scope.provide(childScope)(start).pipe(
    Effect.onExit((exit) =>
      Exit.isFailure(exit) ? Scope.close(childScope, exit) : Effect.void,
    ),
  );
  yield* Scope.provide(childScope)(
    Effect.makeSpanScoped("maia.node.process_host.lifecycle", {
      attributes: Object.fromEntries([
        ["maia.process.tree_id", process_.treeId],
      ]),
      root: true,
    }),
  );
  return {
    ...process_,
    cleanup: closeProcessScope(process_.cleanup, childScope),
    ...(process_.terminalControl === undefined
      ? {}
      : { terminalControl: process_.terminalControl }),
    terminate: closeProcessScope(process_.terminate, childScope),
  };
});

const launchProcess = (
  runtime: NativeProcessHostAdapterRuntime,
  input: NativeProcessHostLaunch,
) => inLifecycleScope(launchInScope(runtime, input));

const adoptProcess = (
  runtime: NativeProcessHostAdapterRuntime,
  adoption: NativeProcessHostAdoption,
) => inLifecycleScope(adoptInScope(runtime, adoption));

const makeAdapter = Effect.fn("NativeProcessHostAdapter.make")(function* (
  options: NativeProcessHostAdapterOptions,
): Effect.fn.Return<NativeProcessHostAdapterService, never, Scope.Scope> {
  const admission =
    options.admissionAuthority === "process_resource_manager"
      ? undefined
      : yield* Semaphore.make(processResourcePolicy.maximumActiveTrees);
  const fibers = yield* FiberSet.make();
  const runtime = { admission, fibers, options };
  return NativeProcessHostAdapter.of({
    admissionAuthority: options.admissionAuthority ?? "adapter",
    adopt: (adoption) => adoptProcess(runtime, adoption),
    launch: (input) => launchProcess(runtime, input),
  });
});

export class NativeProcessHostAdapter extends Context.Service<
  NativeProcessHostAdapter,
  NativeProcessHostAdapterService
>()("@maiaos/node/runtime/process/NativeProcessHostAdapter") {}

export const nativeProcessHostAdapterLayer = (
  options: NativeProcessHostAdapterOptions,
): Layer.Layer<NativeProcessHostAdapter> =>
  Layer.effect(NativeProcessHostAdapter, makeAdapter(options));
