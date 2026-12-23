import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as P from "@maiaos/protocol";
import { Context, Deferred, Effect, FiberSet, Scope, Semaphore } from "effect";

import type { RepositoryInspector } from "../../project-workspace/repository/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import {
  keptTerminalDirectory,
  type KeptTerminalRecords,
  makeKeptTerminalRecords,
} from "../kept/index.js";
import {
  developmentRootFromNodeExecutable,
  makeNodeTerminalScreenService,
  type ScreenSidecarOptions,
  type TerminalScreenService,
} from "../screen/index.js";
import { liveTerminalCommandRequestDigest } from "../storage/commands/index.js";

import { adoptKeptTerminals } from "./adoption.js";
import { createLiveTerminal } from "./launch/index.js";
import { performLiveTerminalNative } from "./launch/index.js";
import {
  type LiveTerminalMetadataReader,
  makeLiveTerminalOutput,
} from "./output/index.js";
import {
  type LiveTerminalRuntimeState,
  signalLiveTerminalFatal,
} from "./runtime-state/index.js";
import { releaseLiveTerminals } from "./supervision/index.js";
import { waitLiveTerminal } from "./wait/index.js";

export type LiveTerminalRuntimeService = {
  readonly acquireController: (
    parameters: P.LiveTerminalControllerAcquireParameters,
  ) => Effect.Effect<P.LiveTerminalControllerAcquireResult, NodeRuntimeError>;
  readonly close: (
    parameters: P.LiveTerminalCloseParameters,
  ) => Effect.Effect<P.LiveTerminalCloseResult, NodeRuntimeError>;
  readonly create: (
    parameters: P.LiveTerminalCreateParameters,
  ) => Effect.Effect<P.LiveTerminalCreateResult, NodeRuntimeError>;
  readonly failure: Effect.Effect<never, NodeRuntimeError>;
  /** Output-owned live metadata projections (OSC 133/7 blocks). */
  readonly liveMetadata?: LiveTerminalMetadataReader;
  /** `terminal.read`: this runtime's memory holds the output, never storage. */
  readonly read: (
    parameters: P.TerminalReadParameters,
  ) => Effect.Effect<P.TerminalReadResult, NodeRuntimeError>;
  readonly releaseController: (
    parameters: P.LiveTerminalControllerReleaseParameters,
  ) => Effect.Effect<P.LiveTerminalControllerReleaseResult, NodeRuntimeError>;
  readonly requestController: (
    parameters: P.LiveTerminalControllerRequestParameters,
  ) => Effect.Effect<P.LiveTerminalControllerRequestResult, NodeRuntimeError>;
  readonly resize: (
    parameters: P.LiveTerminalResizeParameters,
  ) => Effect.Effect<P.LiveTerminalResizeResult, NodeRuntimeError>;
  /** `terminal.screen`: visible VT snapshot rendered on demand by `maia-screen`. */
  readonly screen: (
    parameters: P.TerminalScreenParameters,
  ) => Effect.Effect<P.TerminalScreenResult, NodeRuntimeError>;
  readonly showControllerRequest: (
    parameters: P.LiveTerminalControllerRequestShowParameters,
  ) => Effect.Effect<
    P.LiveTerminalControllerRequestShowResult,
    NodeRuntimeError
  >;
  readonly signal: (
    parameters: P.LiveTerminalSignalParameters,
  ) => Effect.Effect<P.LiveTerminalSignalResult, NodeRuntimeError>;
  /** `terminal.wait`: bounded long-poll over the live output ring and exit. */
  readonly wait: (
    parameters: P.TerminalWaitParameters,
  ) => Effect.Effect<P.TerminalWaitResult, NodeRuntimeError>;
  readonly write: (
    parameters: P.LiveTerminalWriteParameters,
  ) => Effect.Effect<P.LiveTerminalWriteResult, NodeRuntimeError>;
};

const reconcileControllerPolicies = (state: LiveTerminalRuntimeState) =>
  Effect.forEach(
    [...state.active.entries()],
    ([terminalId, entry]) =>
      state.database.reconcileLiveTerminalControllerPolicy({
        terminalGeneration: entry.generation,
        terminalId,
      }),
    { concurrency: 1, discard: true },
  );

const runControllerPolicyClock = (state: LiveTerminalRuntimeState) =>
  Effect.forever(
    Effect.sleep("1 second").pipe(
      Effect.andThen(reconcileControllerPolicies(state)),
    ),
  ).pipe(
    Effect.catch((error) =>
      signalLiveTerminalFatal(
        state,
        error,
        "The live Terminal controller policy clock failed.",
      ),
    ),
  );

type RuntimeInput = {
  readonly database: NodeDatabaseResource;
  readonly inspector: RepositoryInspector["Service"];
  readonly manager: ProcessResourceManagerService;
  /** Where Terminal adoption records live; absent, no Terminal outlives its Node. */
  readonly records?: KeptTerminalRecords;
  readonly screen?: TerminalScreenService;
  readonly screenOptions?: ScreenSidecarOptions;
};

type NativeParameters =
  | P.LiveTerminalCloseParameters
  | P.LiveTerminalResizeParameters
  | P.LiveTerminalSignalParameters
  | P.LiveTerminalWriteParameters;

const bindNative =
  <TResult>(
    state: LiveTerminalRuntimeState,
    method:
      | "terminal.input.write"
      | "terminal.session.close"
      | "terminal.session.resize"
      | "terminal.session.signal",
    parse: (value: unknown) => TResult,
  ) =>
  (parameters: NativeParameters) =>
    performLiveTerminalNative(state, method, parameters).pipe(
      Effect.map(parse),
    );

const controllerCommand =
  <TParameters, TResult>(
    method:
      | "terminal.controller.acquire"
      | "terminal.controller.release"
      | "terminal.controller.request",
    run: (input: {
      readonly parameters: TParameters;
      readonly requestDigest: string;
    }) => Effect.Effect<TResult, NodeRuntimeError>,
  ) =>
  (parameters: TParameters) =>
    run({
      parameters,
      requestDigest: liveTerminalCommandRequestDigest(method, parameters),
    });

const controllerOperations = (
  input: RuntimeInput,
): Pick<
  LiveTerminalRuntimeService,
  | "acquireController"
  | "releaseController"
  | "requestController"
  | "showControllerRequest"
> => ({
  acquireController: controllerCommand(
    "terminal.controller.acquire",
    input.database.acquireLiveTerminalController,
  ),
  releaseController: controllerCommand(
    "terminal.controller.release",
    input.database.releaseLiveTerminalController,
  ),
  requestController: controllerCommand(
    "terminal.controller.request",
    input.database.requestLiveTerminalController,
  ),
  showControllerRequest: input.database.showLiveTerminalControllerRequest,
});

const nativeOperations = (
  state: LiveTerminalRuntimeState,
): Pick<
  LiveTerminalRuntimeService,
  "close" | "resize" | "signal" | "write"
> => ({
  close: bindNative(
    state,
    "terminal.session.close",
    P.liveTerminalCloseResultSchema.parse,
  ),
  resize: bindNative(
    state,
    "terminal.session.resize",
    P.liveTerminalResizeResultSchema.parse,
  ),
  signal: bindNative(
    state,
    "terminal.session.signal",
    P.liveTerminalSignalResultSchema.parse,
  ),
  write: bindNative(
    state,
    "terminal.input.write",
    P.liveTerminalWriteResultSchema.parse,
  ),
});

const runtimeService = (
  state: LiveTerminalRuntimeState,
  input: RuntimeInput,
  waitAdmission: Semaphore.Semaphore,
): LiveTerminalRuntimeService => ({
  ...controllerOperations(input),
  ...nativeOperations(state),
  create: (parameters) => createLiveTerminal(state, parameters),
  failure: Deferred.await(state.fatal),
  liveMetadata: state.output.liveMetadata,
  read: (parameters) =>
    Effect.flatMap(input.database.showTerminal(parameters.terminalId), (row) =>
      state.output.read(row.terminal, parameters),
    ),
  screen: (parameters) =>
    Effect.flatMap(input.database.showTerminal(parameters.terminalId), (row) =>
      state.screen === undefined
        ? Effect.die("LiveTerminalRuntime missing screen service.")
        : state.screen.snapshot(row.terminal, state.output),
    ),
  wait: (parameters) =>
    waitLiveTerminal(
      { database: input.database, output: state.output, waitAdmission },
      parameters,
    ),
});

const makeRuntimeState = Effect.fn("LiveTerminal.makeState")(function* (
  input: RuntimeInput,
  terminals: Scope.Closeable,
): Effect.fn.Return<LiveTerminalRuntimeState, never, Scope.Scope> {
  const screen =
    input.screen ?? (yield* makeNodeTerminalScreenService(input.screenOptions));
  return {
    active: new Map(),
    database: input.database,
    fatal: yield* Deferred.make<never, NodeRuntimeError>(),
    fibers: yield* FiberSet.make<unknown, never>(),
    inspector: input.inspector,
    launchAdmission: yield* Semaphore.make(P.MAX_TERMINAL_LAUNCH_CONCURRENCY),
    manager: input.manager,
    output: yield* makeLiveTerminalOutput(),
    ...(input.records === undefined ? {} : { records: input.records }),
    scope: terminals,
    screen,
  };
});

/**
 * Builds the runtime. With `records`, it takes back each Terminal a former Node
 * kept before it returns, so the Node accepts no request until it has
 * supervised every recorded Terminal again or ended it.
 */
export const makeLiveTerminalRuntime = Effect.fn("LiveTerminal.makeRuntime")(
  function* (
    input: RuntimeInput,
  ): Effect.fn.Return<
    LiveTerminalRuntimeService,
    NodeRuntimeError,
    Scope.Scope
  > {
    const terminals = yield* Scope.make("sequential");
    const state = yield* makeRuntimeState(input, terminals);
    const waitAdmission = yield* Semaphore.make(
      P.MAX_TERMINAL_ACTIVE_LONG_POLLS_GLOBAL,
    );
    yield* Effect.addFinalizer(() => releaseLiveTerminals(state, terminals));
    yield* adoptKeptTerminals(state);
    yield* FiberSet.run(state.fibers, runControllerPolicyClock(state));
    return runtimeService(state, input, waitAdmission);
  },
);

/** What the runtime of one Node profile takes from the Node's start-up. */
type ProfileRuntimeInput = {
  readonly processResources: {
    readonly manager: ProcessResourceManagerService;
  };
  readonly runtime: { readonly inspector: RepositoryInspector["Service"] };
  readonly storage: { readonly database: NodeDatabaseResource };
};

type ProfileScreenOptions = {
  readonly commit?: string;
  readonly nodeExecutablePath?: string;
};

const profileScreenOptions = (
  options?: ProfileScreenOptions,
): ScreenSidecarOptions | undefined => {
  if (options === undefined) return undefined;
  const developmentRoot = developmentRootFromNodeExecutable(
    options.nodeExecutablePath,
    options.commit,
  );
  return {
    ...(developmentRoot === undefined ? {} : { developmentRoot }),
    ...(options.nodeExecutablePath === undefined
      ? {}
      : { nodeExecutablePath: options.nodeExecutablePath }),
  };
};

type ProfileRuntimeLocation =
  | {
      readonly options?: ProfileScreenOptions;
      readonly paths: { readonly stateDirectory: string };
    }
  | { readonly stateDirectory: string };

/** The runtime of one Node profile: its adoption records live in the profile's state folder. */
export const makeProfileLiveTerminalRuntime = (
  location: ProfileRuntimeLocation,
  base: ProfileRuntimeInput,
): Effect.Effect<LiveTerminalRuntimeService, NodeRuntimeError, Scope.Scope> => {
  const stateDirectory =
    "paths" in location
      ? location.paths.stateDirectory
      : location.stateDirectory;
  const resolved = profileScreenOptions(
    "paths" in location ? location.options : undefined,
  );
  return makeKeptTerminalRecords(keptTerminalDirectory(stateDirectory)).pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.flatMap((records) =>
      makeLiveTerminalRuntime({
        database: base.storage.database,
        inspector: base.runtime.inspector,
        manager: base.processResources.manager,
        records,
        ...(resolved === undefined ? {} : { screenOptions: resolved }),
      }),
    ),
  );
};

export class LiveTerminalRuntime extends Context.Service<
  LiveTerminalRuntime,
  LiveTerminalRuntimeService
>()("@maiaos/node/terminal/LiveTerminalRuntime") {}
