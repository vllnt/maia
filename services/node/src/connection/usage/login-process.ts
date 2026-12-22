import type { DetectedExecutor } from "@maiaos/protocol";
import {
  type DateTime,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Option,
  Redacted,
  Ref,
  type Scope,
  Semaphore,
  Stream,
} from "effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";

import { executorSessionMemoryBytes } from "../../harness/host-authority/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  type ManagedProcess,
  type ManagedProcessInput,
  type ProcessResourceLaunchRequest,
  type ProcessResourceManagerService,
  processResourcePolicy,
} from "../../runtime/process/resource/contract/index.js";

import {
  claudeSignInLink,
  EXIT_DEADLINE,
  LINK_DEADLINE,
  MAX_STATUS_LENGTH,
  noLink,
  noPipes,
  notFinished,
  STATUS_DEADLINE,
  unconfirmed,
} from "./sign-in-link.js";

/** What the operator opens to sign a Claude Code account in. */
type ClaudeLogin = {
  readonly authUrl: string;
  readonly expiresAt: string;
  readonly loginId: string;
};

/** Where one account's sign-in runs: its own config root and a private working directory. */
export type ClaudeLoginTarget = {
  readonly connectionId: string;
  readonly root: string;
  readonly temporaryDirectory: string;
};

/** Whether `claude auth status --json` says the account signed in. */
export type ClaudeSignInStatus = Pick<DetectedExecutor, "auth">;

export type ClaudeLoginDependencies = {
  /** The variables the CLI inherits (`HOME`, `LANG`, `LC_ALL`, `PATH`, `USER`); no vendor root. */
  readonly environment: Readonly<Record<string, string>>;
  /** The Node's process manager, which admits every run under the `claude-code-login` owner. */
  readonly manager: ProcessResourceManagerService;
  /** How long a started sign-in waits for its code, and keeps its result for a retry. */
  readonly minutes: number;
  /** Reads the status command's exit code and output. */
  readonly parseStatus: (
    exitCode: number,
    stdout: string,
  ) => ClaudeSignInStatus;
  /** The `claude` a person approved through integration apply. */
  readonly resolveExecutable: () => Effect.Effect<
    { readonly executable: string },
    NodeRuntimeError
  >;
};

/**
 * Claude Code sign-ins, one account at a time. `start`, `complete` and `end`
 * read and change the account's sign-ins, so a caller runs them inside
 * `serialize` for that account, together with its journal write.
 */
export type ClaudeLoginService = {
  /**
   * Hands the waiting CLI the code once and resolves with its result. Until
   * the sign-in expires, a retry for the same sign-in gets the same result.
   */
  readonly complete: (
    connectionId: string,
    loginId: string,
    authorizationCode: Redacted.Redacted,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Ends this sign-in if it still runs, as when the journal refuses its start. */
  readonly end: (connectionId: string, loginId: string) => Effect.Effect<void>;
  /** Holds the account's sign-in lock for the whole effect. */
  readonly serialize: <TValue, TError, TContext>(
    connectionId: string,
    effect: Effect.Effect<TValue, TError, TContext>,
  ) => Effect.Effect<TValue, TError, TContext>;
  /**
   * Ends the account's older sign-in and its CLI first, then runs
   * `claude auth login` for the account's own root and returns its link.
   */
  readonly start: (
    target: ClaudeLoginTarget,
  ) => Effect.Effect<ClaudeLogin, NodeRuntimeError>;
};

/**
 * One sign-in: it takes one code, and its outcome answers every completion
 * until it expires. The code waits in `code` until the hand-over takes it
 * out, and the sign-in clears it when it settles, so no attempt keeps it.
 */
export type Attempt = {
  readonly code: Ref.Ref<Option.Option<Redacted.Redacted>>;
  /**
   * Done once a code arrived; a later one never replaces it. `complete` checks
   * and sets it in separate steps, so first-code-wins holds because callers run
   * it under the account's lock (`serialize`).
   */
  readonly codeArrived: Deferred.Deferred<void>;
  readonly executable: string;
  readonly expiresAt: DateTime.Utc;
  /** A minute past the code's wait, so a retry that lost its answer near the end still gets it. */
  readonly keptUntil: DateTime.Utc;
  readonly link: Deferred.Deferred<string, NodeRuntimeError>;
  readonly loginId: string;
  readonly outcome: Deferred.Deferred<void, NodeRuntimeError>;
  readonly root: string;
  readonly temporaryDirectory: string;
};

/** One account's sign-ins, changed under its lock alone: the running one, and every one kept for a retry. */
export type Account = {
  readonly attempts: Map<string, Attempt>;
  readonly lock: Semaphore.Semaphore;
  readonly running: Map<string, Fiber.Fiber<void>>;
};

export type Context = {
  readonly accounts: Map<string, Account>;
  readonly dependencies: ClaudeLoginDependencies;
  readonly random: SecureRandom.SecureRandom["Service"];
  /** The service's scope: closing it ends every sign-in and its CLI. */
  readonly scope: Scope.Scope;
};

export const accountFor = (context: Context, connectionId: string): Account => {
  const known = context.accounts.get(connectionId);
  if (known !== undefined) return known;
  const account: Account = {
    attempts: new Map(),
    lock: Semaphore.makeUnsafe(1),
    running: new Map(),
  };
  context.accounts.set(connectionId, account);
  return account;
};

const LOGIN_STREAM_LIMITS = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 64 * 1024,
  maximumPendingOutputBytes: processResourcePolicy.maximumPendingOutputBytes,
} as const;

const limitsFor = (duration: Duration.Duration) => {
  const milliseconds = Duration.toMillis(duration);
  return {
    maximumCpuTimeMilliseconds: milliseconds,
    maximumMemoryBytes: executorSessionMemoryBytes({}),
    maximumProcessCount: 16,
    maximumWallTimeMilliseconds: milliseconds,
  };
};

/**
 * One run of the approved `claude` under the sign-in owner: the account's
 * own root, no browser (`BROWSER=true` runs `true`, which opens nothing) and
 * the attempt's private working directory.
 */
const launch = (
  context: Context,
  attempt: Attempt,
  run: {
    readonly arguments_: readonly string[];
    readonly commandId: string;
    readonly duration: Duration.Duration;
    readonly standardInput: "ignore" | "pipe";
  },
): ProcessResourceLaunchRequest => ({
  arguments_: run.arguments_,
  environment: {
    ...context.dependencies.environment,
    ["BROWSER"]: "true",
    ["CLAUDE_CONFIG_DIR"]: attempt.root,
    ["DISABLE_AUTOUPDATER"]: "1",
  },
  executable: attempt.executable,
  limits: limitsFor(run.duration),
  owner: { commandId: run.commandId, kind: "claude-code-login" },
  standardInput: run.standardInput,
  streamLimits: LOGIN_STREAM_LIMITS,
  workingDirectory: attempt.temporaryDirectory,
});

/** The manager ends the login tree a minute after the code's wait, if nothing ended it before. */
const loginRequest = (context: Context, attempt: Attempt) =>
  launch(context, attempt, {
    arguments_: ["auth", "login", "--claudeai"],
    commandId: `connection.login.${attempt.loginId}`,
    duration: Duration.minutes(context.dependencies.minutes + 1),
    standardInput: "pipe",
  });

const statusRequest = (context: Context, attempt: Attempt) =>
  launch(context, attempt, {
    arguments_: ["auth", "status", "--json"],
    commandId: `connection.login.${attempt.loginId}.status`,
    duration: Duration.times(STATUS_DEADLINE, 2),
    standardInput: "ignore",
  });

/** Reads every line to the end, so the CLI never writes to a closed pipe, and keeps the first link. */
const watchLink = (
  stdout: Stream.Stream<Uint8Array, unknown>,
  link: Deferred.Deferred<string, NodeRuntimeError>,
) =>
  Stream.decodeText(stdout).pipe(
    Stream.splitLines,
    Stream.runForEach((line) => {
      const found = claudeSignInLink(line);
      return found === undefined ? Effect.void : Deferred.succeed(link, found);
    }),
    Effect.ignore,
  );

/** The CLI's exit code; a signal or a host failure reads as -1. */
const exitCode = (exit: ManagedProcess["exit"]) =>
  exit.pipe(
    Effect.map((ended_) =>
      ended_.state === "exited" && ended_.code !== null ? ended_.code : -1,
    ),
    Effect.orElseSucceed(() => -1),
  );

type LoginProcess = {
  readonly exit: Fiber.Fiber<number>;
  readonly input: ManagedProcessInput;
};

/** The link, or a failure once the CLI exits or the deadline passes first. */
const awaitLink = (attempt: Attempt, exit: Fiber.Fiber<number>) =>
  Effect.raceFirst(
    Deferred.await(attempt.link),
    Fiber.join(exit).pipe(Effect.andThen(Effect.fail(noLink()))),
  ).pipe(
    Effect.timeoutOrElse({
      duration: LINK_DEADLINE,
      orElse: () => Effect.fail(noLink()),
    }),
  );

/** Spawns the CLI through the manager in the caller's scope and waits for its link. */
const spawnLogin = (
  context: Context,
  attempt: Attempt,
): Effect.Effect<LoginProcess, NodeRuntimeError, Scope.Scope> =>
  Effect.gen(function* () {
    const launched = yield* context.dependencies.manager.spawn(
      loginRequest(context, attempt),
    );
    if (launched.control !== "process" || launched.standardInput === undefined)
      return yield* Effect.fail(noPipes());
    yield* Effect.forkScoped(watchLink(launched.standardOutput, attempt.link));
    yield* Effect.forkScoped(
      Effect.ignore(Stream.runDrain(launched.standardError)),
    );
    const exit = yield* Effect.forkScoped(exitCode(launched.exit));
    yield* awaitLink(attempt, exit);
    return { exit, input: launched.standardInput };
  });

/** Takes the code out of the attempt, so it lives on in the CLI's input alone. */
const takeCode = (attempt: Attempt): Effect.Effect<string, NodeRuntimeError> =>
  Deferred.await(attempt.codeArrived).pipe(
    Effect.andThen(Ref.getAndSet(attempt.code, Option.none())),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(notFinished()),
        onSome: (code) => Effect.succeed(Redacted.value(code)),
      }),
    ),
  );

/** Writes the code and its newline once it arrives; the CLI's exit or the code's wait first fails. */
const handOver = (context: Context, attempt: Attempt, process: LoginProcess) =>
  Effect.raceFirst(
    takeCode(attempt),
    Effect.raceFirst(
      Fiber.join(process.exit),
      Effect.sleep(Duration.minutes(context.dependencies.minutes)),
    ).pipe(Effect.andThen(Effect.fail(notFinished()))),
  ).pipe(
    Effect.flatMap((pasted) =>
      process.input.write(new TextEncoder().encode(`${pasted}\n`)),
    ),
    Effect.andThen(process.input.close),
  );

/** The CLI's exit code once it took the code; one that runs past the deadline reads as -1. */
export const loginExit = (context: Context, attempt: Attempt) =>
  Effect.scoped(
    spawnLogin(context, attempt).pipe(
      Effect.flatMap((process) =>
        handOver(context, attempt, process).pipe(
          Effect.andThen(
            Fiber.join(process.exit).pipe(
              Effect.timeoutOrElse({
                duration: EXIT_DEADLINE,
                orElse: () => Effect.succeed(-1),
              }),
            ),
          ),
        ),
      ),
    ),
  );

const UNKNOWN_STATUS: ClaudeSignInStatus = {
  auth: "unknown",
};

const collect = (stream: Stream.Stream<Uint8Array, unknown>) =>
  Stream.decodeText(stream).pipe(
    Stream.runFold(
      () => "",
      (text, chunk: string) => `${text}${chunk}`.slice(0, MAX_STATUS_LENGTH),
    ),
  );

/** `claude auth status --json` on the account's root, under the same owner; a failed or late read reads as unknown. */
const readStatus = (context: Context, attempt: Attempt) =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched = yield* context.dependencies.manager.spawn(
        statusRequest(context, attempt),
      );
      yield* Effect.forkScoped(
        Effect.ignore(Stream.runDrain(launched.standardError)),
      );
      const [stdout, code] = yield* Effect.all(
        [collect(launched.standardOutput), exitCode(launched.exit)],
        { concurrency: 2 },
      );
      return context.dependencies.parseStatus(code, stdout);
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: STATUS_DEADLINE,
      orElse: () => Effect.succeed(UNKNOWN_STATUS),
    }),
    Effect.orElseSucceed(() => UNKNOWN_STATUS),
  );

/** Signed in when the status says so; signed out fails, and a status the Node cannot read fails closed. */
export const confirm = (context: Context, attempt: Attempt) =>
  readStatus(context, attempt).pipe(
    Effect.flatMap(({ auth }) => {
      if (auth === "vendor-login") return Effect.void;
      return Effect.fail(auth === "none" ? notFinished() : unconfirmed());
    }),
  );
