import { userInfo } from "node:os";

import {
  type LiveTerminalCreateParameters,
  type LiveTerminalCreateResult,
  liveTerminalCreateResultSchema,
  MAX_TERMINAL_MUTATION_WAIT_MS,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
} from "@maiaos/protocol";
import { Effect, Scope } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors.js";
import type {
  ManagedInteractiveTerminalProcess,
  ManagedProcess,
  ProcessResourceLaunchRequest,
} from "../runtime/process/resource/contract/contract.js";

import {
  asRuntimeFailure,
  type LiveTerminalRuntimeState,
  mutationIdentity,
  persistedLiveTerminalResult,
  recordLiveTerminalAcknowledgementLost,
  recordLiveTerminalInterrupted,
  recordLiveTerminalUnknown,
} from "./live-runtime-state.js";
import {
  cleanupUnacknowledgedTerminal,
  superviseLiveTerminalProcess,
} from "./live-supervision.js";
import {
  liveTerminalCommandRequestDigest,
  type PreparedLiveTerminalCreate,
} from "./storage/live-commands.js";
import type { LiveTerminalLaunchContext } from "./storage/live-launch-context.js";
import type { LiveTerminalMutationRecord } from "./storage/live-mutations.js";

type TerminalAccount = {
  readonly homedir: string;
  readonly shell: string;
  readonly username: string;
};

const admittedTerminalAccount = (account: TerminalAccount): TerminalAccount => {
  if (
    account.shell === "/bin/zsh" &&
    account.username.length > 0 &&
    account.homedir.length > 0
  ) {
    return account;
  }
  throw makeNodeRuntimeError(
    "path_invalid",
    "The authenticated local account is not admitted for /bin/zsh login Terminal use.",
  );
};

const accountEnvironment = (
  account: TerminalAccount,
): Readonly<NodeJS.ProcessEnv> => ({
  ["COLORTERM"]: "truecolor",
  ["HOME"]: account.homedir,
  ["LANG"]: "C",
  ["LOGNAME"]: account.username,
  ["PATH"]: "/usr/bin:/bin:/usr/sbin:/sbin",
  ["SHELL"]: account.shell,
  ["TERM"]: "xterm-256color",
  ["USER"]: account.username,
});

const terminalEnvironment = () =>
  Effect.try({
    catch: (error) =>
      asRuntimeFailure(
        error,
        "The authenticated local account could not be resolved for the Terminal.",
      ),
    try: () => {
      const account = userInfo({ encoding: "utf8" });
      return accountEnvironment(
        admittedTerminalAccount({
          homedir: account.homedir,
          shell: account.shell ?? "",
          username: account.username,
        }),
      );
    },
  });

type LaunchRequestInput = {
  readonly context: LiveTerminalLaunchContext;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly parameters: LiveTerminalCreateParameters;
  readonly terminalId: string;
};

const repositoryAuthority = (context: LiveTerminalLaunchContext) => ({
  gitCommonDevice: context.gitCommonDirectoryIdentity.device.toString(),
  gitCommonDirectory: context.gitCommonDirectory,
  gitCommonInode: context.gitCommonDirectoryIdentity.inode.toString(),
  rootDevice: context.rootIdentity.device.toString(),
  rootInode: context.rootIdentity.inode.toString(),
  rootPath: context.rootPath,
});

const interactiveLimits = {
  maximumCpuTimeMilliseconds: 7 * 24 * 60 * 60 * 1000,
  maximumMemoryBytes: 64 * 1024 * 1024 * 1024,
  maximumProcessCount: 1024,
  maximumWallTimeMilliseconds: 7 * 24 * 60 * 60 * 1000,
} as const;

const interactiveStreamLimits = {
  maximumDataChunkBytes: MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  maximumPendingInputBytes: 64 * 1024,
  maximumPendingOutputBytes: 256 * 1024,
} as const;

const launchRequest = (
  input: LaunchRequestInput,
): ProcessResourceLaunchRequest => ({
  arguments_: ["-l"],
  environment: input.environment,
  executable: "/bin/zsh",
  interactiveTerminal: {
    columns: input.parameters.columns,
    generation: 1,
    nativeOperationSequence: 1,
    rows: input.parameters.rows,
    terminalId: input.terminalId,
  },
  limits: interactiveLimits,
  owner: {
    commandId: input.parameters.commandId,
    kind: "interactive-terminal",
    terminalId: input.terminalId,
    workspaceId: input.parameters.workspaceId,
  },
  repositoryAuthority: repositoryAuthority(input.context),
  standardInput: "pipe",
  streamLimits: interactiveStreamLimits,
  workingDirectory: input.context.workingDirectory,
});

const requireInteractiveProcess = (
  process_: ManagedProcess,
): Effect.Effect<
  ManagedInteractiveTerminalProcess,
  ReturnType<typeof makeNodeRuntimeError>
> =>
  process_.control === "interactive-terminal"
    ? Effect.succeed(process_)
    : Effect.fail(
        makeNodeRuntimeError(
          "internal_error",
          "The ProcessResourceManager did not expose Terminal control.",
        ),
      );

type LiveTerminalLaunchDependencies = {
  readonly environment: typeof terminalEnvironment;
  readonly supervise: (
    state: LiveTerminalRuntimeState,
    terminalId: string,
    process_: ManagedInteractiveTerminalProcess,
  ) => Effect.Effect<void, ReturnType<typeof makeNodeRuntimeError>>;
};

const defaultLaunchDependencies: LiveTerminalLaunchDependencies = {
  environment: terminalEnvironment,
  supervise: superviseLiveTerminalProcess,
};

type PreparedLaunch = {
  readonly mutation: LiveTerminalMutationRecord;
  readonly request: ProcessResourceLaunchRequest;
  readonly state: "prepared";
  readonly verifyAuthority: Effect.Effect<
    void,
    ReturnType<typeof makeNodeRuntimeError>
  >;
};

type LaunchPreflight =
  | PreparedLaunch
  | {
      readonly result: LiveTerminalCreateResult;
      readonly state: "acknowledged";
    };

type PreflightInput = {
  readonly dependencies: LiveTerminalLaunchDependencies;
  readonly parameters: LiveTerminalCreateParameters;
  readonly requestDigest: string;
  readonly state: LiveTerminalRuntimeState;
};

const prepareLaunchRequest = Effect.fn("LiveTerminal.prepareLaunchRequest")(
  function* (
    input: PreflightInput,
    prepared: PreparedLiveTerminalCreate,
  ): Effect.fn.Return<PreparedLaunch, ReturnType<typeof makeNodeRuntimeError>> {
    const context = yield* input.state.database.readLiveTerminalLaunchContext(
      input.parameters.workspaceId,
    );
    const verifyAuthority = input.state.inspector.revalidate(context);
    yield* verifyAuthority;
    const environment = yield* input.dependencies.environment();
    return {
      mutation: prepared.mutation,
      request: launchRequest({
        context,
        environment,
        parameters: input.parameters,
        terminalId: prepared.mutation.terminalId,
      }),
      state: "prepared",
      verifyAuthority,
    };
  },
);

const preflightLiveTerminalCreate = Effect.fn("LiveTerminal.preflightCreate")(
  function* (
    input: PreflightInput,
  ): Effect.fn.Return<
    LaunchPreflight,
    ReturnType<typeof makeNodeRuntimeError>
  > {
    const prepared = yield* input.state.database.prepareLiveTerminalCreate({
      parameters: input.parameters,
      requestDigest: input.requestDigest,
    });
    if (prepared.mutation.dispatchState !== "acknowledged") {
      return yield* prepareLaunchRequest(input, prepared);
    }
    const result = yield* input.state.database.acknowledgeLiveTerminalCreate({
      commandId: input.parameters.commandId,
      requestDigest: input.requestDigest,
    });
    return { result, state: "acknowledged" };
  },
);

type RestoreInterruptibility = <TValue, TError, TRequirements>(
  effect: Effect.Effect<TValue, TError, TRequirements>,
) => Effect.Effect<TValue, TError, TRequirements>;

type AttemptInput = PreparedLaunch & {
  readonly dependencies: LiveTerminalLaunchDependencies;
  readonly parameters: LiveTerminalCreateParameters;
  readonly requestDigest: string;
  readonly runtime: LiveTerminalRuntimeState;
};

const spawnLiveTerminal = (
  input: AttemptInput,
  restore: RestoreInterruptibility,
) =>
  restore(
    input.runtime.manager.spawn(input.request).pipe(
      Scope.provide(input.runtime.scope),
      Effect.flatMap(requireInteractiveProcess),
      Effect.timeoutOrElse({
        duration: MAX_TERMINAL_MUTATION_WAIT_MS,
        orElse: () =>
          Effect.fail(
            makeNodeRuntimeError(
              "deadline_exceeded",
              "The live Terminal launch acknowledgement deadline expired.",
              true,
            ),
          ),
      }),
    ),
  );

const removeExactActiveProcess = (
  state: LiveTerminalRuntimeState,
  terminalId: string,
  process_: ManagedInteractiveTerminalProcess,
): void => {
  if (state.active.get(terminalId)?.process === process_) {
    state.active.delete(terminalId);
  }
};

const acknowledgementLostCompensation = (input: {
  readonly attempted: LiveTerminalMutationRecord;
  readonly process_: ManagedInteractiveTerminalProcess;
  readonly requestDigest: string;
  readonly state: LiveTerminalRuntimeState;
}) =>
  cleanupUnacknowledgedTerminal(input.process_, {
    generation: input.attempted.generation,
    terminalId: input.attempted.terminalId,
  }).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        removeExactActiveProcess(
          input.state,
          input.attempted.terminalId,
          input.process_,
        );
      }),
    ),
    Effect.flatMap((settlement) =>
      recordLiveTerminalAcknowledgementLost({
        mutation: input.attempted,
        requestDigest: input.requestDigest,
        settlement,
        state: input.state,
      }),
    ),
  );

type LaunchedCreateInput = AttemptInput & {
  readonly attempted: LiveTerminalMutationRecord;
  readonly process_: ManagedInteractiveTerminalProcess;
};

const superviseLaunchedCreate = (
  input: LaunchedCreateInput,
  restore: RestoreInterruptibility,
  cleanup: ReturnType<typeof acknowledgementLostCompensation>,
) =>
  restore(
    input.dependencies.supervise(
      input.runtime,
      input.attempted.terminalId,
      input.process_,
    ),
  ).pipe(
    Effect.as(true as const),
    Effect.catch(() => cleanup.pipe(Effect.map((result) => ({ result })))),
    Effect.onInterrupt(() => cleanup.pipe(Effect.asVoid)),
  );

const completeLaunchedCreate = Effect.fn("LiveTerminal.completeLaunchedCreate")(
  function* (input: LaunchedCreateInput, restore: RestoreInterruptibility) {
    const cleanup = acknowledgementLostCompensation({
      attempted: input.attempted,
      process_: input.process_,
      requestDigest: input.requestDigest,
      state: input.runtime,
    });
    const supervised = yield* superviseLaunchedCreate(input, restore, cleanup);
    if (supervised !== true) return supervised.result;
    return yield* input.runtime.database
      .acknowledgeLiveTerminalCreate({
        commandId: input.parameters.commandId,
        requestDigest: input.requestDigest,
      })
      .pipe(Effect.catch(() => cleanup));
  },
);

const claimAttemptedMutation = Effect.fn("LiveTerminal.claimAttemptedMutation")(
  function* (input: AttemptInput) {
    const claimed =
      yield* input.runtime.database.claimLiveTerminalMutationDispatch({
        ...mutationIdentity(input.mutation),
        verifyAuthority: input.verifyAuthority,
      });
    return yield* input.runtime.database.markLiveTerminalMutationAttempted(
      mutationIdentity(claimed),
    );
  },
);

const spawnAttemptedTerminal = (
  input: AttemptInput,
  attempted: LiveTerminalMutationRecord,
  restore: RestoreInterruptibility,
) =>
  spawnLiveTerminal(input, restore).pipe(
    Effect.map((process_) => ({ process_, state: "launched" as const })),
    Effect.catch((error) =>
      recordLiveTerminalUnknown({
        error,
        mutation: attempted,
        requestDigest: input.requestDigest,
        state: input.runtime,
      }).pipe(Effect.map((result) => ({ result, state: "unknown" as const }))),
    ),
    Effect.onInterrupt(() =>
      recordLiveTerminalInterrupted(
        input.runtime,
        attempted,
        input.requestDigest,
      ),
    ),
  );

const executeAttemptedCreate = Effect.fn("LiveTerminal.executeAttemptedCreate")(
  function* (input: AttemptInput, restore: RestoreInterruptibility) {
    const attempted = yield* claimAttemptedMutation(input);
    const launched = yield* spawnAttemptedTerminal(input, attempted, restore);
    if (launched.state === "unknown") return launched.result;
    return yield* completeLaunchedCreate(
      { ...input, attempted, process_: launched.process_ },
      restore,
    );
  },
);

const requireDarwinTerminalCandidate = (): Effect.Effect<
  void,
  ReturnType<typeof makeNodeRuntimeError>
> =>
  process.platform === "darwin"
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Interactive live Terminals are a macOS-only source candidate.",
        ),
      );

const findDuplicateCreate = (
  state: LiveTerminalRuntimeState,
  parameters: LiveTerminalCreateParameters,
  requestDigest: string,
) =>
  persistedLiveTerminalResult(state, {
    commandId: parameters.commandId,
    method: "terminal.create",
    requestDigest,
    schema: liveTerminalCreateResultSchema,
  });

const createUnderPermit = Effect.fn("LiveTerminal.createUnderPermit")(
  function* (input: PreflightInput) {
    const preflight = yield* preflightLiveTerminalCreate(input);
    if (preflight.state === "acknowledged") return preflight.result;
    return yield* Effect.uninterruptibleMask((restore) =>
      executeAttemptedCreate(
        {
          ...preflight,
          dependencies: input.dependencies,
          parameters: input.parameters,
          requestDigest: input.requestDigest,
          runtime: input.state,
        },
        restore,
      ),
    );
  },
);

const createLiveTerminalWithDependencies = Effect.fn("LiveTerminal.create")(
  function* (
    state: LiveTerminalRuntimeState,
    parameters: LiveTerminalCreateParameters,
    dependencies: LiveTerminalLaunchDependencies,
  ): Effect.fn.Return<
    LiveTerminalCreateResult,
    ReturnType<typeof makeNodeRuntimeError>
  > {
    yield* requireDarwinTerminalCandidate();
    const requestDigest = liveTerminalCommandRequestDigest(
      "terminal.create",
      parameters,
    );
    const duplicate = yield* findDuplicateCreate(
      state,
      parameters,
      requestDigest,
    );
    if (duplicate !== undefined) return duplicate;
    return yield* state.launchAdmission.withPermit(
      createUnderPermit({
        dependencies,
        parameters,
        requestDigest,
        state,
      }).pipe(
        Effect.map((result) => liveTerminalCreateResultSchema.parse(result)),
      ),
    );
  },
);

export const createLiveTerminal = (
  state: LiveTerminalRuntimeState,
  parameters: LiveTerminalCreateParameters,
): Effect.Effect<
  LiveTerminalCreateResult,
  ReturnType<typeof makeNodeRuntimeError>
> =>
  createLiveTerminalWithDependencies(
    state,
    parameters,
    defaultLaunchDependencies,
  );

export const liveTerminalLaunchInternals = {
  createLiveTerminalWithDependencies,
};
