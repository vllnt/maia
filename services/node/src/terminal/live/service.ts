import {
  type LiveTerminalCloseParameters,
  type LiveTerminalCloseResult,
  liveTerminalCloseResultSchema,
  type LiveTerminalControllerAcquireParameters,
  type LiveTerminalControllerAcquireResult,
  type LiveTerminalControllerReleaseParameters,
  type LiveTerminalControllerReleaseResult,
  type LiveTerminalControllerRequestParameters,
  type LiveTerminalControllerRequestResult,
  type LiveTerminalControllerRequestShowParameters,
  type LiveTerminalControllerRequestShowResult,
  type LiveTerminalCreateParameters,
  type LiveTerminalCreateResult,
  type LiveTerminalResizeParameters,
  type LiveTerminalResizeResult,
  liveTerminalResizeResultSchema,
  type LiveTerminalSignalParameters,
  type LiveTerminalSignalResult,
  liveTerminalSignalResultSchema,
  type LiveTerminalWriteParameters,
  type LiveTerminalWriteResult,
  liveTerminalWriteResultSchema,
  MAX_TERMINAL_LAUNCH_CONCURRENCY,
  type TerminalReadParameters,
  type TerminalReadResult,
} from "@maiaos/protocol";
import {
  Context,
  Deferred,
  Effect,
  FiberSet,
  type Scope,
  Semaphore,
} from "effect";

import type { RepositoryInspector } from "../../project-workspace/repository/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import { liveTerminalCommandRequestDigest } from "../storage/commands/index.js";

import { createLiveTerminal } from "./launch.js";
import { performLiveTerminalNative } from "./native-control.js";
import { makeLiveTerminalOutput } from "./output.js";
import {
  type LiveTerminalRuntimeState,
  signalLiveTerminalFatal,
} from "./runtime-state.js";

export type LiveTerminalRuntimeService = {
  readonly acquireController: (
    parameters: LiveTerminalControllerAcquireParameters,
  ) => Effect.Effect<LiveTerminalControllerAcquireResult, NodeRuntimeError>;
  readonly close: (
    parameters: LiveTerminalCloseParameters,
  ) => Effect.Effect<LiveTerminalCloseResult, NodeRuntimeError>;
  readonly create: (
    parameters: LiveTerminalCreateParameters,
  ) => Effect.Effect<LiveTerminalCreateResult, NodeRuntimeError>;
  readonly failure: Effect.Effect<never, NodeRuntimeError>;
  /** `terminal.read`: this runtime's memory holds the output, never storage. */
  readonly read: (
    parameters: TerminalReadParameters,
  ) => Effect.Effect<TerminalReadResult, NodeRuntimeError>;
  readonly releaseController: (
    parameters: LiveTerminalControllerReleaseParameters,
  ) => Effect.Effect<LiveTerminalControllerReleaseResult, NodeRuntimeError>;
  readonly requestController: (
    parameters: LiveTerminalControllerRequestParameters,
  ) => Effect.Effect<LiveTerminalControllerRequestResult, NodeRuntimeError>;
  readonly resize: (
    parameters: LiveTerminalResizeParameters,
  ) => Effect.Effect<LiveTerminalResizeResult, NodeRuntimeError>;
  readonly showControllerRequest: (
    parameters: LiveTerminalControllerRequestShowParameters,
  ) => Effect.Effect<LiveTerminalControllerRequestShowResult, NodeRuntimeError>;
  readonly signal: (
    parameters: LiveTerminalSignalParameters,
  ) => Effect.Effect<LiveTerminalSignalResult, NodeRuntimeError>;
  readonly write: (
    parameters: LiveTerminalWriteParameters,
  ) => Effect.Effect<LiveTerminalWriteResult, NodeRuntimeError>;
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
};

const nativeResult = <TResult>(input: {
  readonly method:
    | "terminal.input.write"
    | "terminal.session.close"
    | "terminal.session.resize"
    | "terminal.session.signal";
  readonly parameters:
    | LiveTerminalCloseParameters
    | LiveTerminalResizeParameters
    | LiveTerminalSignalParameters
    | LiveTerminalWriteParameters;
  readonly parse: (value: unknown) => TResult;
  readonly state: LiveTerminalRuntimeState;
}) =>
  performLiveTerminalNative(input.state, input.method, input.parameters).pipe(
    Effect.map(input.parse),
  );

const controllerRequestOperations = (
  input: RuntimeInput,
): Pick<
  LiveTerminalRuntimeService,
  "requestController" | "showControllerRequest"
> => ({
  requestController: (parameters) =>
    input.database.requestLiveTerminalController({
      parameters,
      requestDigest: liveTerminalCommandRequestDigest(
        "terminal.controller.request",
        parameters,
      ),
    }),
  showControllerRequest: (parameters) =>
    input.database.showLiveTerminalControllerRequest(parameters),
});

const controllerLeaseOperations = (
  input: RuntimeInput,
): Pick<
  LiveTerminalRuntimeService,
  "acquireController" | "releaseController"
> => ({
  acquireController: (parameters) =>
    input.database.acquireLiveTerminalController({
      parameters,
      requestDigest: liveTerminalCommandRequestDigest(
        "terminal.controller.acquire",
        parameters,
      ),
    }),
  releaseController: (parameters) =>
    input.database.releaseLiveTerminalController({
      parameters,
      requestDigest: liveTerminalCommandRequestDigest(
        "terminal.controller.release",
        parameters,
      ),
    }),
});

const nativeSessionOperations = (
  state: LiveTerminalRuntimeState,
): Pick<LiveTerminalRuntimeService, "close" | "resize" | "signal"> => ({
  close: (parameters) =>
    nativeResult({
      method: "terminal.session.close",
      parameters,
      parse: liveTerminalCloseResultSchema.parse,
      state,
    }),
  resize: (parameters) =>
    nativeResult({
      method: "terminal.session.resize",
      parameters,
      parse: liveTerminalResizeResultSchema.parse,
      state,
    }),
  signal: (parameters) =>
    nativeResult({
      method: "terminal.session.signal",
      parameters,
      parse: liveTerminalSignalResultSchema.parse,
      state,
    }),
});

const runtimeService = (
  state: LiveTerminalRuntimeState,
  input: RuntimeInput,
): LiveTerminalRuntimeService => ({
  ...controllerLeaseOperations(input),
  ...controllerRequestOperations(input),
  ...nativeSessionOperations(state),
  create: (parameters) => createLiveTerminal(state, parameters),
  failure: Deferred.await(state.fatal),
  read: (parameters) =>
    input.database
      .showTerminal(parameters.terminalId)
      .pipe(
        Effect.flatMap(({ terminal }) =>
          state.output.read(terminal, parameters),
        ),
      ),
  write: (parameters) =>
    nativeResult({
      method: "terminal.input.write",
      parameters,
      parse: liveTerminalWriteResultSchema.parse,
      state,
    }),
});

export const makeLiveTerminalRuntime = Effect.fn("LiveTerminal.makeRuntime")(
  function* (
    input: RuntimeInput,
  ): Effect.fn.Return<LiveTerminalRuntimeService, never, Scope.Scope> {
    const state: LiveTerminalRuntimeState = {
      active: new Map(),
      database: input.database,
      fatal: yield* Deferred.make<never, NodeRuntimeError>(),
      fibers: yield* FiberSet.make<unknown, never>(),
      inspector: input.inspector,
      launchAdmission: yield* Semaphore.make(MAX_TERMINAL_LAUNCH_CONCURRENCY),
      manager: input.manager,
      output: yield* makeLiveTerminalOutput(),
      scope: yield* Effect.scope,
    };
    yield* FiberSet.run(state.fibers, runControllerPolicyClock(state));
    return runtimeService(state, input);
  },
);

export class LiveTerminalRuntime extends Context.Service<
  LiveTerminalRuntime,
  LiveTerminalRuntimeService
>()("@maiaos/node/terminal/LiveTerminalRuntime") {}
