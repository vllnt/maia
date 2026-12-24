import { userInfo } from "node:os";

import {
  type LiveTerminalCreateParameters,
  type LiveTerminalCreateResult,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  TERMINAL_PROGRAM_NOT_ADMITTED_ERROR_CODE,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  admittedTerminalProgram,
  admittedTerminalShell,
  type ManagedInteractiveTerminalProcess,
  type ManagedProcess,
  processResourcePolicy,
  TERMINAL_LOGIN_SHELLS,
  TERMINAL_PATH,
  TERMINAL_PROGRAMS,
  terminalShellArguments,
} from "../../../runtime/process/resource/contract/index.js";
import type { KeptTerminalRecord } from "../../kept/index.js";
import type { PreparedLiveTerminalCreate } from "../../storage/commands/index.js";
import type {
  LiveTerminalLaunchContext,
  LiveTerminalMutationRecord,
} from "../../storage/live/index.js";
import {
  asRuntimeFailure,
  type LiveTerminalRuntimeState,
} from "../runtime-state/index.js";
import { superviseLiveTerminalProcess } from "../supervision/index.js";

type TerminalAccount = {
  readonly homedir: string;
  readonly shell: string;
  readonly username: string;
};

const programNotAdmitted = (message: string) =>
  makeNodeRuntimeError(TERMINAL_PROGRAM_NOT_ADMITTED_ERROR_CODE, message);

/** The account's login shell runs the Terminal, so the list must hold it. */
export const admittedTerminalAccount = (
  account: TerminalAccount,
): TerminalAccount => {
  if (account.username.length === 0 || account.homedir.length === 0) {
    throw makeNodeRuntimeError(
      "path_invalid",
      "The authenticated local account has no name or home directory for a Terminal.",
    );
  }
  if (!admittedTerminalShell(account.shell)) {
    throw programNotAdmitted(
      `The account's login shell ${account.shell || "(none)"} is not a listed Terminal shell; listed: ${TERMINAL_LOGIN_SHELLS.join(", ")}.`,
    );
  }
  return account;
};

export const requireAdmittedProgram = (
  parameters: LiveTerminalCreateParameters,
): Effect.Effect<void, ReturnType<typeof makeNodeRuntimeError>> =>
  parameters.program === undefined ||
  admittedTerminalProgram(parameters.program.name)
    ? Effect.void
    : Effect.fail(
        programNotAdmitted(
          `${parameters.program.name} is not a listed Terminal program; listed: ${TERMINAL_PROGRAMS.join(", ")}.`,
        ),
      );

export const accountEnvironment = (
  account: TerminalAccount,
): Readonly<NodeJS.ProcessEnv> => ({
  ["COLORTERM"]: "truecolor",
  ["HOME"]: account.homedir,
  ["LANG"]: "C",
  ["LOGNAME"]: account.username,
  // Says where a program runs, so it can skip a job stop no shell could continue. Never identity or authority.
  ["MAIA_TERMINAL_PANE"]: "1",
  ["PATH"]: TERMINAL_PATH,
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
  readonly shell: string;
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
  maximumPendingOutputBytes: processResourcePolicy.maximumPendingOutputBytes,
} as const;

const launchRequest = (
  input: LaunchRequestInput,
): KeptTerminalRecord["request"] => ({
  arguments_: terminalShellArguments(input.parameters.program),
  environment: input.environment,
  executable: input.shell,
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

export const requireInteractiveProcess = (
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

export type LiveTerminalLaunchDependencies = {
  readonly environment: typeof terminalEnvironment;
  readonly supervise: (
    state: LiveTerminalRuntimeState,
    terminalId: string,
    process_: ManagedInteractiveTerminalProcess,
  ) => Effect.Effect<void, ReturnType<typeof makeNodeRuntimeError>>;
};

export const defaultLaunchDependencies: LiveTerminalLaunchDependencies = {
  environment: terminalEnvironment,
  supervise: superviseLiveTerminalProcess,
};

export type PreparedLaunch = {
  readonly mutation: LiveTerminalMutationRecord;
  readonly request: KeptTerminalRecord["request"];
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

export type PreflightInput = {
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
    const shell = environment.SHELL;
    if (shell === undefined || !admittedTerminalShell(shell)) {
      return yield* Effect.fail(
        programNotAdmitted("The Terminal environment names no listed shell."),
      );
    }
    return {
      mutation: prepared.mutation,
      request: launchRequest({
        context,
        environment,
        parameters: input.parameters,
        shell,
        terminalId: prepared.mutation.terminalId,
      }),
      state: "prepared",
      verifyAuthority,
    };
  },
);

export const preflightLiveTerminalCreate = Effect.fn(
  "LiveTerminal.preflightCreate",
)(function* (
  input: PreflightInput,
): Effect.fn.Return<LaunchPreflight, ReturnType<typeof makeNodeRuntimeError>> {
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
});
