import {
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  Redacted,
  type Scope,
  Stream,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { executorSessionMemoryBytes } from "../../harness/host-authority/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type ManagedProcess,
  type ManagedProcessInput,
  type ProcessResourceLaunchRequest,
  type ProcessResourceManagerService,
  processResourcePolicy,
} from "../../runtime/process/resource/contract/index.js";
import { readClaudeStatus } from "../system/index.js";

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

export type ClaudeLoginDependencies = {
  /** The variables the CLI inherits (`HOME`, `LANG`, `LC_ALL`, `PATH`, `USER`); no vendor root. */
  readonly environment: Readonly<Record<string, string>>;
  /** The Node's process manager, which admits the run under the `claude-code-login` owner. */
  readonly manager: ProcessResourceManagerService;
  /** How long a started sign-in waits for its code. */
  readonly minutes: number;
  /** The `claude` a person approved through integration apply. */
  readonly resolveExecutable: () => Effect.Effect<
    { readonly executable: string },
    NodeRuntimeError
  >;
};

export type ClaudeLoginService = {
  /**
   * Hands the waiting CLI the code once and resolves with its result; a
   * retry while that result is pending waits for the same result.
   */
  readonly complete: (
    connectionId: string,
    loginId: string,
    authorizationCode: Redacted.Redacted,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Ends this sign-in if it still waits, as when the journal refuses its start. */
  readonly end: (connectionId: string, loginId: string) => Effect.Effect<void>;
  /** Runs `claude auth login` for the account's own root and returns the link it prints. */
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
/** The CLI re-prompts on a code without its `#state` part and never exits. */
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

/** One sign-in waiting for its code; it takes one, and every completion awaits its one result. */
type Waiting = {
  readonly authorizationCode: Deferred.Deferred<Redacted.Redacted>;
  readonly connectionId: string;
  readonly executable: string;
  readonly loginId: string;
  readonly outcome: Deferred.Deferred<void, NodeRuntimeError>;
  readonly root: string;
};

type Context = {
  readonly dependencies: ClaudeLoginDependencies;
  /** One sign-in fiber per account: a new start replaces the older one. */
  readonly fibers: FiberMap.FiberMap<string>;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly spawner: ChildProcessSpawner["Service"];
  readonly waiting: Map<string, Waiting>;
};

const LOGIN_STREAM_LIMITS = {
  maximumDataChunkBytes: 16 * 1024,
  maximumPendingInputBytes: 64 * 1024,
  maximumPendingOutputBytes: processResourcePolicy.maximumPendingOutputBytes,
} as const;

/** The manager ends the tree a minute after the code's wait, if nothing ended it before. */
const loginLimits = (minutes: number) => {
  const wallTime = Duration.toMillis(Duration.minutes(minutes + 1));
  return {
    maximumCpuTimeMilliseconds: wallTime,
    maximumMemoryBytes: executorSessionMemoryBytes({}),
    maximumProcessCount: 16,
    maximumWallTimeMilliseconds: wallTime,
  };
};

/** The account's own root and no browser (`BROWSER=true` runs `true`, which opens nothing), under the sign-in owner. */
const loginRequest = (
  context: Context,
  entry: Waiting,
  temporaryDirectory: string,
): ProcessResourceLaunchRequest => ({
  arguments_: ["auth", "login", "--claudeai"],
  environment: {
    ...context.dependencies.environment,
    ["BROWSER"]: "true",
    ["CLAUDE_CONFIG_DIR"]: entry.root,
    ["DISABLE_AUTOUPDATER"]: "1",
  },
  executable: entry.executable,
  limits: loginLimits(context.dependencies.minutes),
  owner: {
    commandId: `connection.login.${entry.loginId}`,
    kind: "claude-code-login",
  },
  standardInput: "pipe",
  streamLimits: LOGIN_STREAM_LIMITS,
  workingDirectory: temporaryDirectory,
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

type LoginProcess = {
  readonly exit: Fiber.Fiber<number>;
  readonly input: ManagedProcessInput;
};

/** Writes the code and its newline once it arrives; the CLI's exit or the deadline first fails. */
const handOver = (context: Context, entry: Waiting, process: LoginProcess) =>
  Effect.raceFirst(
    Deferred.await(entry.authorizationCode).pipe(Effect.map(Redacted.value)),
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

/**
 * A failed exit fails. After a clean exit, a status that says signed out
 * fails, and one Maia cannot read leaves the sign-in standing.
 */
const result = (context: Context, entry: Waiting, process: LoginProcess) =>
  Fiber.join(process.exit).pipe(
    Effect.timeoutOrElse({
      duration: EXIT_DEADLINE,
      orElse: () => Effect.succeed(-1),
    }),
    Effect.flatMap((exitCode) =>
      exitCode === 0
        ? readClaudeStatus({
            configDirectory: entry.root,
            environment: context.dependencies.environment,
            executable: entry.executable,
            spawner: context.spawner,
            timeout: STATUS_DEADLINE,
          })
        : Effect.fail(notFinished()),
    ),
    Effect.flatMap(({ auth }) => {
      if (auth === "none") return Effect.fail(notFinished());
      return auth === "vendor-login"
        ? Effect.void
        : Effect.logWarning(
            "Claude Code signed in; the Node could not confirm it yet.",
          );
    }),
  );

/** The CLI's exit code; a signal or a host failure reads as -1. */
const exitCode = (exit: ManagedProcess["exit"]) =>
  exit.pipe(
    Effect.map((ended) =>
      ended.state === "exited" && ended.code !== null ? ended.code : -1,
    ),
    Effect.orElseSucceed(() => -1),
  );

/** The link, or a failure once the CLI exits or the deadline passes first. */
const awaitLink = (link: SignInInput["link"], exit: Fiber.Fiber<number>) =>
  Effect.raceFirst(
    Deferred.await(link),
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
  entry: Waiting,
  input: SignInInput,
): Effect.Effect<LoginProcess, unknown, Scope.Scope> =>
  Effect.gen(function* () {
    const launched = yield* context.dependencies.manager.spawn(
      loginRequest(context, entry, input.temporaryDirectory),
    );
    if (launched.control !== "process" || launched.standardInput === undefined)
      return yield* Effect.fail(noPipes());
    yield* Effect.forkScoped(watchLink(launched.standardOutput, input.link));
    yield* Effect.forkScoped(
      Effect.ignore(Stream.runDrain(launched.standardError)),
    );
    const exit = yield* Effect.forkScoped(exitCode(launched.exit));
    yield* awaitLink(input.link, exit);
    return { exit, input: launched.standardInput };
  });

type SignInInput = {
  readonly link: Deferred.Deferred<string, NodeRuntimeError>;
  readonly temporaryDirectory: string;
};

/** Every way a sign-in ends, an interruption included, stops taking codes first, then settles both waits once. */
const settle =
  (context: Context, entry: Waiting, link: SignInInput["link"]) =>
  (exit: Exit.Exit<unknown, unknown>) =>
    Effect.sync(() => {
      if (context.waiting.get(entry.connectionId) === entry)
        context.waiting.delete(entry.connectionId);
    }).pipe(
      Effect.andThen(Deferred.fail(link, noLink())),
      Effect.andThen(
        Exit.isSuccess(exit)
          ? Deferred.done(entry.outcome, Exit.void)
          : Deferred.fail(entry.outcome, notFinished()),
      ),
    );

/** The whole sign-in, in one scope: closing it ends the CLI and its tree. */
const signIn = (context: Context, entry: Waiting, input: SignInInput) =>
  spawnLogin(context, entry, input).pipe(
    Effect.flatMap((process) =>
      handOver(context, entry, process).pipe(
        Effect.andThen(result(context, entry, process)),
      ),
    ),
    Effect.scoped,
    Effect.onExit(settle(context, entry, input.link)),
  );

const makeOutcome: Effect.Effect<Waiting["outcome"]> = Deferred.make();

const waitingFor = (
  context: Context,
  target: ClaudeLoginTarget,
): Effect.Effect<Waiting, NodeRuntimeError> =>
  Effect.gen(function* () {
    const { executable } = yield* context.dependencies.resolveExecutable();
    const uuid = yield* context.random.uuidV4();
    return {
      authorizationCode: yield* Deferred.make<Redacted.Redacted>(),
      connectionId: target.connectionId,
      executable,
      loginId: `login_${uuid.replaceAll("-", "")}`,
      outcome: yield* makeOutcome,
      root: target.root,
    };
  });

const start = Effect.fn("ClaudeLogin.start")(function* (
  context: Context,
  target: ClaudeLoginTarget,
) {
  const entry = yield* waitingFor(context, target);
  const now = yield* DateTime.now;
  const link = yield* Deferred.make<string, NodeRuntimeError>();
  context.waiting.set(target.connectionId, entry);
  yield* FiberMap.run(
    context.fibers,
    target.connectionId,
    signIn(context, entry, {
      link,
      temporaryDirectory: target.temporaryDirectory,
    }).pipe(Effect.ignore),
  );
  return {
    authUrl: yield* Deferred.await(link),
    expiresAt: DateTime.formatIso(
      DateTime.add(now, { minutes: context.dependencies.minutes }),
    ),
    loginId: entry.loginId,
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
  const entry = context.waiting.get(request.connectionId);
  if (entry?.loginId !== request.loginId)
    return yield* Effect.fail(nothingWaiting());
  if (!Redacted.value(request.authorizationCode).includes("#"))
    return yield* Effect.fail(partialCode());
  yield* Deferred.succeed(entry.authorizationCode, request.authorizationCode);
  return yield* Deferred.await(entry.outcome);
});

/**
 * Claude Code's sign-in for a Maia-managed account, finished by a code the
 * person pastes. The CLI keeps the PKCE verifier and writes the credential in
 * the account's own root; Maia sees the link and passes the code through
 * once, keeping neither. Waiting sign-ins live in memory and in the caller's
 * scope, so a Node restart ends them and the person starts again.
 */
export const makeClaudeLoginService = (
  dependencies: ClaudeLoginDependencies,
): Effect.Effect<
  ClaudeLoginService,
  never,
  ChildProcessSpawner | Scope.Scope | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const context: Context = {
      dependencies,
      fibers: yield* FiberMap.make<string>(),
      random: yield* SecureRandom.SecureRandom,
      spawner: yield* ChildProcessSpawner,
      waiting: new Map(),
    };
    return {
      complete: (connectionId, loginId, authorizationCode) =>
        complete(context, { authorizationCode, connectionId, loginId }),
      end: (connectionId, loginId) =>
        context.waiting.get(connectionId)?.loginId === loginId
          ? FiberMap.remove(context.fibers, connectionId)
          : Effect.void,
      start: (target) => start(context, target),
    };
  });
