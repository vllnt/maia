import type { Connection } from "@maiaos/protocol";
import {
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Redacted,
  Scope,
  Stream,
} from "effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcess from "effect/process/ChildProcess";
import type {
  ChildProcessHandle,
  ChildProcessSpawner,
} from "effect/process/ChildProcessSpawner";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { parseClaudeStatus } from "../system/index.js";

/** What the operator opens to sign a Claude Code account in. */
type ClaudeLogin = {
  readonly authUrl: string;
  readonly expiresAt: string;
  readonly loginId: string;
};

export type ClaudeLoginDependencies = {
  /** Makes each sign-in's unguessable id. */
  readonly crypto: SecureRandom.SecureRandom["Service"];
  /** The variables the CLI inherits (`HOME`, `LANG`, `LC_ALL`, `PATH`, `USER`); no vendor root. */
  readonly environment: Readonly<Record<string, string>>;
  /** How long a started sign-in waits for its code. */
  readonly minutes: number;
  /** The `claude` a person approved through integration apply. */
  readonly resolveExecutable: () => Effect.Effect<
    { readonly executable: string },
    NodeRuntimeError
  >;
  /** Owns every waiting sign-in; closing it ends them. */
  readonly scope: Scope.Scope;
  readonly spawner: ChildProcessSpawner["Service"];
};

export type ClaudeLoginService = {
  /** Hands the waiting CLI the code once, then asks the CLI for the account's sign-in status. */
  readonly complete: (
    connection: Connection,
    loginId: string,
    code: Redacted.Redacted,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Runs `claude auth login` for the account's own root and returns the link it prints. */
  readonly start: (
    connection: Connection,
    temporaryDirectory: string,
  ) => Effect.Effect<ClaudeLogin, NodeRuntimeError>;
};

const VENDOR_DOMAINS = ["anthropic.com", "claude.ai", "claude.com"];
/** Under the browser's 30 s request deadline: the CLI prints its link at once. */
const LINK_DEADLINE = Duration.seconds(20);
/** The code exchange and the status read stay within 28 s together. */
const EXIT_DEADLINE = Duration.seconds(20);
const STATUS_DEADLINE = Duration.seconds(8);
const MAX_LINK_LENGTH = 2048;
const MAX_STATUS_LENGTH = 64 * 1024;

const isVendorHost = (hostname: string): boolean =>
  VENDOR_DOMAINS.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
  );

/**
 * The sign-in link in one line the CLI printed: the first `https://` address
 * on a Claude or Anthropic host, on the default port, without credentials.
 */
export const claudeSignInLink = (line: string): string | undefined =>
  [...line.matchAll(/https:\/\/\S+/gu)]
    .map(([candidate]) => candidate)
    .find((candidate) => {
      if (candidate.length > MAX_LINK_LENGTH || !URL.canParse(candidate))
        return false;
      const url = new URL(candidate);
      return (
        url.protocol === "https:" &&
        url.username === "" &&
        url.password === "" &&
        url.port === "" &&
        isVendorHost(url.hostname)
      );
    });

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

/** One sign-in waiting for its code; it takes one. */
type Waiting = {
  readonly connectionId: string;
  readonly exited: Deferred.Deferred<number>;
  readonly root: string;
  readonly scope: Scope.Closeable;
  readonly write: (bytes: Uint8Array) => Effect.Effect<void, unknown>;
};

type Run = {
  readonly arguments_: readonly string[];
  readonly cwd: string;
  readonly executable: string;
  readonly root: string;
  readonly stdin: "ignore" | "pipe";
};

/** The account's own root and no browser: `BROWSER=true` runs `true`, which opens nothing. */
const command = (dependencies: ClaudeLoginDependencies, run: Run) =>
  ChildProcess.make(run.executable, [...run.arguments_], {
    cwd: run.cwd,
    env: {
      ...dependencies.environment,
      ["BROWSER"]: "true",
      ["CLAUDE_CONFIG_DIR"]: run.root,
    },
    extendEnv: false,
    forceKillAfter: Duration.seconds(1),
    stderr: "pipe",
    stdin: run.stdin,
    stdout: "pipe",
  });

/** Reads every line to the end, so the CLI never writes to a closed pipe, and keeps the first link. */
const watchLink = (
  stdout: Stream.Stream<Uint8Array, unknown>,
  link: Deferred.Deferred<string>,
) =>
  Stream.decodeText(stdout).pipe(
    Stream.splitLines,
    Stream.runForEach((line) => {
      const found = claudeSignInLink(line);
      return found === undefined ? Effect.void : Deferred.succeed(link, found);
    }),
    Effect.ignore,
  );

/** Fibers in the sign-in's scope: the link, a drained stderr and the exit code. */
const watch = (handle: ChildProcessHandle) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const link = yield* Deferred.make<string>();
    const exited = yield* Deferred.make<number>();
    yield* Effect.forkIn(watchLink(handle.stdout, link), scope);
    yield* Effect.forkIn(Effect.ignore(Stream.runDrain(handle.stderr)), scope);
    yield* Effect.forkIn(
      handle.exitCode.pipe(
        Effect.map(Number),
        Effect.orElseSucceed(() => -1),
        Effect.flatMap((code) => Deferred.succeed(exited, code)),
      ),
      scope,
    );
    return { exited, link };
  });

/** Spawns the CLI inside the sign-in's scope and waits for its link; an exit first fails. */
const spawnLogin = (dependencies: ClaudeLoginDependencies, run: Run) =>
  Effect.gen(function* () {
    const handle = yield* dependencies.spawner.spawn(
      command(dependencies, run),
    );
    const { exited, link } = yield* watch(handle);
    const authUrl = yield* Effect.raceFirst(
      Deferred.await(link),
      Deferred.await(exited).pipe(Effect.andThen(Effect.fail(noLink()))),
    ).pipe(
      Effect.timeoutOrElse({
        duration: LINK_DEADLINE,
        orElse: () => Effect.fail(noLink()),
      }),
    );
    return {
      authUrl,
      exited,
      write: (bytes: Uint8Array) =>
        Stream.run(Stream.make(bytes), handle.stdin),
    };
  }).pipe(
    Effect.mapError((error) =>
      error instanceof NodeRuntimeError ? error : noLink(),
    ),
  );

/** Whether the finished status command reports the account signed in. */
const reportsSignedIn = (handle: ChildProcessHandle) =>
  Effect.all(
    [
      Stream.decodeText(handle.stdout).pipe(
        Stream.runFold(
          () => "",
          (text: string, chunk: string) =>
            text.length >= MAX_STATUS_LENGTH ? text : text + chunk,
        ),
      ),
      Stream.runDrain(handle.stderr),
      handle.exitCode,
    ],
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(
      ([stdout, , exitCode]) =>
        parseClaudeStatus(Number(exitCode), stdout).auth === "vendor-login",
    ),
  );

/** `claude auth status --json` on the account's root: signed in on exit 0 with `loggedIn` alone. */
const signedIn = (
  dependencies: ClaudeLoginDependencies,
  run: Pick<Run, "executable" | "root">,
) =>
  dependencies.spawner
    .spawn(
      command(dependencies, {
        ...run,
        arguments_: ["auth", "status", "--json"],
        cwd: run.root,
        stdin: "ignore",
      }),
    )
    .pipe(
      Effect.flatMap(reportsSignedIn),
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: STATUS_DEADLINE,
        orElse: () => Effect.succeed(false),
      }),
      Effect.orElseSucceed(() => false),
    );

const rootOf = (
  connection: Connection,
): Effect.Effect<string, NodeRuntimeError> =>
  connection.configRoot.kind === "maia-managed"
    ? Effect.succeed(connection.configRoot.path)
    : Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "Maia signs in Maia-managed roots alone.",
        ),
      );

type Context = {
  readonly dependencies: ClaudeLoginDependencies;
  readonly waiting: Map<string, Waiting>;
};

/** Ends the sign-in at its deadline or when the CLI exits, whichever comes first. */
const supervise = (context: Context, loginId: string, entry: Waiting) =>
  Effect.forkIn(
    Effect.raceFirst(
      Deferred.await(entry.exited),
      Effect.sleep(Duration.minutes(context.dependencies.minutes)),
    ).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          if (context.waiting.get(loginId) === entry)
            context.waiting.delete(loginId);
          return Scope.close(entry.scope, Exit.void);
        }),
      ),
    ),
    context.dependencies.scope,
  );

/** A new sign-in ends an older one of the same account, so one CLI at a time writes its root. */
const endEarlier = (context: Context, connectionId: string) =>
  Effect.forEach(
    [...context.waiting].filter(
      ([, entry]) => entry.connectionId === connectionId,
    ),
    ([loginId, entry]) => {
      context.waiting.delete(loginId);
      return Scope.close(entry.scope, Exit.void);
    },
    { discard: true },
  );

/** Spawns the CLI in a scope of its own, which a failure before the link closes. */
const launch = (context: Context, run: Omit<Run, "arguments_" | "stdin">) =>
  Effect.gen(function* () {
    const scope = yield* Scope.fork(context.dependencies.scope);
    const spawned = yield* spawnLogin(context.dependencies, {
      ...run,
      arguments_: ["auth", "login", "--claudeai"],
      stdin: "pipe",
    }).pipe(
      Scope.provide(scope),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
    return { ...spawned, scope };
  });

const start = Effect.fn("ClaudeLogin.start")(function* (
  context: Context,
  connection: Connection,
  temporaryDirectory: string,
) {
  const root = yield* rootOf(connection);
  yield* Effect.suspend(() => endEarlier(context, connection.connectionId));
  const { executable } = yield* context.dependencies.resolveExecutable();
  const spawned = yield* launch(context, {
    cwd: temporaryDirectory,
    executable,
    root,
  });
  const now = yield* DateTime.now;
  const loginId = `login_${(yield* context.dependencies.crypto.uuidV4()).replaceAll("-", "")}`;
  const entry: Waiting = {
    ...spawned,
    connectionId: connection.connectionId,
    root,
  };
  context.waiting.set(loginId, entry);
  yield* supervise(context, loginId, entry);
  return {
    authUrl: spawned.authUrl,
    expiresAt: DateTime.formatIso(
      DateTime.add(now, { minutes: context.dependencies.minutes }),
    ),
    loginId,
  };
});

/** Writes the code and its newline once, then waits for the CLI's exit and asks for its status. */
const finish = (
  context: Context,
  entry: Waiting,
  input: { readonly code: Redacted.Redacted; readonly executable: string },
) =>
  entry.write(new TextEncoder().encode(`${Redacted.value(input.code)}\n`)).pipe(
    Effect.andThen(
      Deferred.await(entry.exited).pipe(
        Effect.timeoutOrElse({
          duration: EXIT_DEADLINE,
          orElse: () => Effect.succeed(-1),
        }),
      ),
    ),
    Effect.flatMap((exitCode) =>
      exitCode === 0
        ? signedIn(context.dependencies, {
            executable: input.executable,
            root: entry.root,
          })
        : Effect.succeed(false),
    ),
    Effect.orElseSucceed(() => false),
    Effect.ensuring(Scope.close(entry.scope, Exit.void)),
  );

const complete = Effect.fn("ClaudeLogin.complete")(function* (
  context: Context,
  connection: Connection,
  request: { readonly code: Redacted.Redacted; readonly loginId: string },
) {
  const entry = context.waiting.get(request.loginId);
  if (entry?.connectionId !== connection.connectionId)
    return yield* Effect.fail(nothingWaiting());
  context.waiting.delete(request.loginId);
  const { executable } = yield* context.dependencies
    .resolveExecutable()
    .pipe(Effect.onError(() => Scope.close(entry.scope, Exit.void)));
  const finished = yield* finish(context, entry, {
    code: request.code,
    executable,
  });
  if (!finished) return yield* Effect.fail(notFinished());
});

/**
 * Claude Code's sign-in for a Maia-managed account, finished by a code the
 * person pastes. The CLI keeps the PKCE verifier and writes the credential in
 * the account's own root; Maia sees the link and passes the code through
 * once, keeping neither. Waiting sign-ins live in memory, so a Node restart
 * ends them and the person starts again.
 */
export const makeClaudeLoginService = (
  dependencies: ClaudeLoginDependencies,
): ClaudeLoginService => {
  const context: Context = { dependencies, waiting: new Map() };
  return {
    complete: (connection, loginId, code) =>
      complete(context, connection, { code, loginId }),
    start: (connection, temporaryDirectory) =>
      start(context, connection, temporaryDirectory),
  };
};
