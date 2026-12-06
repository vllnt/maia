import type { DetectedExecutor } from "@maiaos/protocol";
import {
  Cause,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Redacted,
  Ref,
  type Scope,
  Semaphore,
  Stream,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { executorSessionMemoryBytes } from "../../harness/host-authority/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type ManagedProcess,
  type ManagedProcessInput,
  type ProcessResourceLaunchRequest,
  type ProcessResourceManagerService,
  processResourcePolicy,
} from "../../runtime/process/resource/contract/index.js";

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

const LINK_HOSTS = new Set([
  "claude.ai",
  "claude.com",
  "console.anthropic.com",
  "platform.claude.com",
]);
/** Under the SDK's 15 s start deadline: the CLI prints its link at once. */
const LINK_DEADLINE = Duration.seconds(12);
/** The code exchange and the status read stay within 20 s, under the browser's 30 s. */
const EXIT_DEADLINE = Duration.seconds(15);
const STATUS_DEADLINE = Duration.seconds(5);
const MAX_LINK_LENGTH = 2048;
const MAX_STATUS_LENGTH = 64 * 1024;

const vendorUrl = (candidate: string): undefined | URL => {
  if (candidate.length > MAX_LINK_LENGTH || !URL.canParse(candidate)) return;
  const url = new URL(candidate);
  return url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    LINK_HOSTS.has(url.hostname)
    ? url
    : undefined;
};

/**
 * The manual-code sign-in link in one line the CLI printed: the OAuth
 * endpoint with `code=true` on a Claude or Anthropic `https://` host, whose
 * callback page is on such a host too, never on localhost.
 */
export const claudeSignInLink = (line: string): string | undefined =>
  [...line.matchAll(/https:\/\/\S+/gu)]
    .map(([candidate]) => vendorUrl(candidate))
    .find(
      (url) =>
        url !== undefined &&
        url.pathname.endsWith("/oauth/authorize") &&
        url.searchParams.get("code") === "true" &&
        vendorUrl(url.searchParams.get("redirect_uri") ?? "") !== undefined,
    )?.href;

const noLink = () =>
  makeNodeRuntimeError(
    "transport_failed",
    "Claude Code did not print a sign-in link. Start sign-in again.",
  );
const nothingWaiting = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "No Claude Code sign-in is waiting for this code. Start sign-in again.",
  );
const notFinished = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "Claude Code could not finish sign-in. Start sign-in again.",
  );
const unconfirmed = () =>
  makeNodeRuntimeError(
    "transport_failed",
    "Claude Code finished, but the Node could not confirm the sign-in. Check the account before you use it.",
  );
const replaced = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "This sign-in was replaced by a newer sign-in. Use the newest link.",
  );
const ended = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "This Claude Code sign-in ended. Start sign-in again.",
  );
/** The CLI prompts again for a code without its `#state` part and never exits. */
const partialCode = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "That is not the whole code: copy all of it, including the # in the middle. The sign-in still waits for it.",
  );
const noPipes = () =>
  makeNodeRuntimeError(
    "transport_failed",
    "The Claude Code sign-in process has no input to take the code.",
  );

/**
 * One sign-in: it takes one code, and its outcome answers every completion
 * until it expires. The code waits in `code` until the hand-over takes it
 * out, and the sign-in clears it when it settles, so no attempt keeps it.
 */
type Attempt = {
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
type Account = {
  readonly attempts: Map<string, Attempt>;
  readonly lock: Semaphore.Semaphore;
  readonly running: Map<string, Fiber.Fiber<void>>;
};

type Context = {
  readonly accounts: Map<string, Account>;
  readonly dependencies: ClaudeLoginDependencies;
  readonly random: SecureRandom.SecureRandom["Service"];
  /** The service's scope: closing it ends every sign-in and its CLI. */
  readonly scope: Scope.Scope;
};

const accountFor = (context: Context, connectionId: string): Account => {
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
const loginExit = (context: Context, attempt: Attempt) =>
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
const confirm = (context: Context, attempt: Attempt) =>
  readStatus(context, attempt).pipe(
    Effect.flatMap(({ auth }) => {
      if (auth === "vendor-login") return Effect.void;
      return Effect.fail(auth === "none" ? notFinished() : unconfirmed());
    }),
  );

type Failure = {
  /** A defect's whole cause, for the log; a typed error or an interruption has none. */
  readonly defect?: string;
  readonly error: NodeRuntimeError;
};

/** Why a sign-in ended: its own error, or a plain one for an interruption or a defect. */
const failureOf = (
  exit: Exit.Exit<void, NodeRuntimeError>,
): Failure | undefined => {
  if (Exit.isSuccess(exit)) return undefined;
  if (Cause.hasInterruptsOnly(exit.cause)) return { error: ended() };
  const error = Cause.squash(exit.cause);
  return error instanceof NodeRuntimeError
    ? { error }
    : { defect: Cause.pretty(exit.cause), error: notFinished() };
};

/**
 * Settles the link and the outcome once and drops a code that never went
 * out. A sign-in that a newer start replaced, or that `end` ended, already
 * holds its reason. The log carries the error and a defect's cause: neither
 * holds the code, which travels as a `Redacted` value and in the CLI's
 * input alone.
 */
const settle =
  (attempt: Attempt) => (exit: Exit.Exit<void, NodeRuntimeError>) => {
    const failure = failureOf(exit);
    // The outcome settles before the code clears: a completion that lands
    // between the two sees the outcome and drops its own code.
    const cleared = Ref.set(attempt.code, Option.none());
    if (failure === undefined)
      return Deferred.done(attempt.outcome, Exit.void).pipe(
        Effect.andThen(cleared),
      );
    const { defect, error } = failure;
    return Deferred.fail(attempt.link, error).pipe(
      Effect.andThen(Deferred.fail(attempt.outcome, error)),
      Effect.andThen(cleared),
      Effect.andThen(
        Effect.logWarning("Claude Code sign-in ended without signing in.").pipe(
          Effect.annotateLogs({
            errorCode: error.code,
            errorMessage: error.message,
            ...(defect === undefined ? {} : { cause: defect }),
          }),
        ),
      ),
    );
  };

/** The whole sign-in: the CLI in its own scope, then the status read. */
const signIn = (context: Context, attempt: Attempt) =>
  loginExit(context, attempt).pipe(
    Effect.flatMap((code) =>
      code === 0 ? confirm(context, attempt) : Effect.fail(notFinished()),
    ),
    Effect.onExit(settle(attempt)),
    Effect.ignore,
  );

/** Gives each sign-in of the account that still runs its reason, then ends its CLI and waits until it ends. */
const stopRunning = (
  account: Account,
  reason: NodeRuntimeError,
  loginId?: string,
) =>
  Effect.forEach(
    [...account.running].filter(
      ([id]) => loginId === undefined || id === loginId,
    ),
    ([id, fiber]) => {
      const attempt = account.attempts.get(id);
      account.running.delete(id);
      const settled =
        attempt === undefined
          ? Effect.void
          : Deferred.fail(attempt.link, reason).pipe(
              Effect.andThen(Deferred.fail(attempt.outcome, reason)),
            );
      return settled.pipe(Effect.andThen(Fiber.interrupt(fiber)));
    },
    { discard: true },
  );

/** Forgets sign-ins a minute past their expiry. */
const prune = (account: Account) =>
  DateTime.now.pipe(
    Effect.flatMap((now) =>
      Effect.sync(() => {
        account.attempts.forEach((attempt, loginId) => {
          if (DateTime.isGreaterThan(now, attempt.keptUntil))
            account.attempts.delete(loginId);
        });
      }),
    ),
  );

const makeOutcome: Effect.Effect<Attempt["outcome"]> = Deferred.make();
const makeSignal: Effect.Effect<Attempt["codeArrived"]> = Deferred.make();

const newAttempt = (
  context: Context,
  target: ClaudeLoginTarget,
): Effect.Effect<Attempt, NodeRuntimeError> =>
  Effect.gen(function* () {
    const { executable } = yield* context.dependencies.resolveExecutable();
    const uuid = yield* context.random.uuidV4();
    const now = yield* DateTime.now;
    const { minutes } = context.dependencies;
    return {
      code: yield* Ref.make(Option.none<Redacted.Redacted>()),
      codeArrived: yield* makeSignal,
      executable,
      expiresAt: DateTime.add(now, { minutes }),
      keptUntil: DateTime.add(now, { minutes: minutes + 1 }),
      link: yield* Deferred.make<string, NodeRuntimeError>(),
      loginId: `login_${uuid.replaceAll("-", "")}`,
      outcome: yield* makeOutcome,
      root: target.root,
      temporaryDirectory: target.temporaryDirectory,
    };
  });

const start = Effect.fn("ClaudeLogin.start")(function* (
  context: Context,
  target: ClaudeLoginTarget,
) {
  const account = accountFor(context, target.connectionId);
  yield* prune(account);
  // A start that cannot resolve the approved binary leaves the waiting sign-in alone.
  const attempt = yield* newAttempt(context, target);
  // The older CLI ends before the new one starts: two never share one root.
  yield* stopRunning(account, replaced());
  account.attempts.set(attempt.loginId, attempt);
  account.running.set(
    attempt.loginId,
    yield* Effect.forkIn(signIn(context, attempt), context.scope),
  );
  // A start cut short before its link ends its own CLI.
  const authUrl = yield* Deferred.await(attempt.link).pipe(
    Effect.onInterrupt(() => stopAttempt(account, attempt.loginId)),
  );
  return {
    authUrl,
    expiresAt: DateTime.formatIso(attempt.expiresAt),
    loginId: attempt.loginId,
  };
});

const complete = Effect.fn("ClaudeLogin.complete")(function* (
  context: Context,
  request: {
    readonly authorizationCode: Redacted.Redacted;
    readonly connectionId: string;
    readonly loginId: string;
  },
) {
  const account = context.accounts.get(request.connectionId);
  if (account !== undefined) yield* prune(account);
  const attempt = account?.attempts.get(request.loginId);
  if (attempt === undefined) return yield* Effect.fail(nothingWaiting());
  const settled = yield* Deferred.isDone(attempt.outcome);
  const arrived = yield* Deferred.isDone(attempt.codeArrived);
  if (!settled && !arrived) {
    if (!Redacted.value(request.authorizationCode).includes("#"))
      return yield* Effect.fail(partialCode());
    yield* Ref.set(attempt.code, Option.some(request.authorizationCode));
    yield* Deferred.done(attempt.codeArrived, Exit.void);
    // A sign-in that settled meanwhile never takes the code: drop it here.
    if (yield* Deferred.isDone(attempt.outcome))
      yield* Ref.set(attempt.code, Option.none());
  }
  return yield* Deferred.await(attempt.outcome);
});

/** Ends one sign-in and its CLI, and forgets it. */
const stopAttempt = (account: Account, loginId: string) =>
  stopRunning(account, ended(), loginId).pipe(
    Effect.andThen(
      Effect.sync(() => {
        account.attempts.delete(loginId);
      }),
    ),
  );

const end = (context: Context, connectionId: string, loginId: string) =>
  Effect.suspend(() => {
    const account = context.accounts.get(connectionId);
    return account === undefined ? Effect.void : stopAttempt(account, loginId);
  });

/**
 * Claude Code's sign-in for a Maia-managed account, finished by a code the
 * person pastes. The CLI keeps the PKCE verifier and writes the credential in
 * the account's own root; Maia sees the link and passes the code through
 * once, keeping neither. Sign-ins live in memory and in the caller's scope,
 * so a Node restart ends them and the person starts again.
 */
export const makeClaudeLoginService = (
  dependencies: ClaudeLoginDependencies,
): Effect.Effect<
  ClaudeLoginService,
  never,
  Scope.Scope | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const context: Context = {
      accounts: new Map(),
      dependencies,
      random: yield* SecureRandom.SecureRandom,
      scope: yield* Effect.scope,
    };
    return {
      complete: (connectionId, loginId, authorizationCode) =>
        complete(context, { authorizationCode, connectionId, loginId }),
      end: (connectionId, loginId) => end(context, connectionId, loginId),
      serialize: (connectionId, effect) =>
        Effect.suspend(() =>
          accountFor(context, connectionId).lock.withPermits(1)(effect),
        ),
      start: (target) => start(context, target),
    };
  });
