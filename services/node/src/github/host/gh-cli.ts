import { HOST_AUTHORITY_DISABLED_ERROR_CODE } from "@maiaos/protocol";
import {
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  type PlatformError,
  Ref,
  Schema,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import {
  type ChildProcessHandle,
  ChildProcessSpawner,
} from "effect/process/ChildProcessSpawner";

import type { GitNetworkAccess } from "../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { HostAuthoritySetting } from "../../session/host-authority/index.js";
import {
  type CodeHostChecks,
  jobPath,
  type LogTail,
  logTailOf,
  readHeadChecksWith,
} from "../checks/index.js";
import {
  type GithubClient,
  GithubReadFailure,
  MAX_BACKOFF_INTERVALS,
  MAX_RESPONSE_BYTES,
  POLL_INTERVAL_SECONDS,
  readPullRequestWith,
  REQUEST_DEADLINE,
} from "../index.js";

import {
  accountsOfAuthStatus,
  ghVersionOf,
  githubProvider,
  providerOfAccounts,
  type SupportedProvider,
} from "./status.js";

/** Why a GraphQL read through `gh` failed, each with its own fix. */
export type GhReadReason =
  | "forbidden"
  | "gh_missing"
  | "host_authority_off"
  | "not_found"
  | "rate_limited"
  | "signed_out"
  | "unavailable";

export class GhReadFailure extends Data.TaggedError("GhReadFailure")<{
  readonly reason: GhReadReason;
}> {}

/**
 * Why a REST call through `gh` failed: a read's reasons, the code host
 * refusing a change that conflicts with its state (`conflict`, HTTP 409),
 * or one it does not allow (`rejected`, HTTP 405 or 422).
 */
export type GhWriteReason = "conflict" | "rejected" | GhReadReason;

export class GhWriteFailure extends Data.TaggedError("GhWriteFailure")<{
  readonly reason: GhWriteReason;
}> {}

/**
 * One REST call: text fields pass raw (`-f`), never read from a file; a
 * number or a boolean passes typed (`-F`).
 */
export type GhRestRequest = {
  readonly fields?: Readonly<Record<string, boolean | number | string>>;
  readonly method: "GET" | "PATCH" | "POST" | "PUT";
  readonly path: string;
};

/** A GraphQL variable: text passes raw, a number as a number. */
export type GhVariables = Readonly<Record<string, number | string>>;

/** Reads pull requests through the host's own signed-in `gh` CLI (D-461). */
export type GithubHostReader = GithubClient & {
  /**
   * A pull request's check runs, an Actions job's log and a rerun of one
   * job through `gh`: its one write is a POST to a job's rerun path and to
   * no other. A ship's and a merge's writes go through `rest`.
   */
  readonly checks: CodeHostChecks;
  /**
   * One GraphQL query through `gh api graphql`, bounded like every read: the
   * response body, or why `gh` refused it.
   */
  readonly graphql: (
    query: string,
    variables: GhVariables,
  ) => Effect.Effect<string, GhReadFailure>;
  /**
   * What a push to github.com uses: Git asks `gh auth git-credential`, which
   * answers with the host's own sign-in, so the Node never holds the token.
   * Fails like `ready` when host authority is off or `gh` has no sign-in.
   */
  readonly pushAccess: Effect.Effect<GitNetworkAccess, NodeRuntimeError>;
  /**
   * Succeeds when the Node may read through `gh`: host authority is on, and
   * `gh auth status` succeeds. Fails naming what is missing.
   */
  readonly ready: Effect.Effect<void, NodeRuntimeError>;
  /** One REST call through `gh api`, bounded like every read: the response body, or why it failed. */
  readonly rest: (
    request: GhRestRequest,
  ) => Effect.Effect<string, GhWriteFailure>;
  /**
   * Where GitHub stands on this Node for the source-control status: whether
   * `gh` is on the PATH, its version and its signed-in accounts, or that host
   * authority is off, in which case no `gh` runs.
   */
  readonly status: Effect.Effect<SupportedProvider>;
};

export class GithubHostClient extends Context.Service<
  GithubHostClient,
  GithubHostReader
>()("@maiaos/node/github/GithubHostClient") {}

export type GithubHostInput = {
  /** Each command's time limit; the default is the GitHub request deadline, and tests shorten it. */
  readonly deadline?: Duration.Input;
  /** The Node's own environment; `gh` gets the variables it finds its sign-in with, and no token. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** The Node's kill switch for host authority; absent means disabled. */
  readonly hostAuthority?: HostAuthoritySetting;
};

/**
 * What `gh` reads its stored sign-in and locale with. A token variable never
 * passes: `gh` uses the sign-in the person stored with `gh auth login`.
 */
const INHERITED_KEYS = [
  "DBUS_SESSION_BUS_ADDRESS",
  "GH_CONFIG_DIR",
  "HOME",
  "LANG",
  "LC_ALL",
  "PATH",
  "USER",
  "XDG_CONFIG_HOME",
  "XDG_RUNTIME_DIR",
] as const;
const FIXED_ENVIRONMENT = {
  ["GH_HOST"]: "github.com",
  ["GH_NO_UPDATE_NOTIFIER"]: "1",
  ["GH_PROMPT_DISABLED"]: "1",
  ["NO_COLOR"]: "1",
} as const;
/** `gh` exits 4 when a command needs a sign-in it does not have. */
const SIGN_IN_REQUIRED_EXIT = 4;
const MAX_ERROR_BYTES = 4096;
const API_ARGUMENTS = [
  "api",
  "--method",
  "GET",
  "-H",
  "Accept: application/vnd.github+json",
  "-H",
  "X-GitHub-Api-Version: 2022-11-28",
  "--",
] as const;
const STATUS_ARGUMENTS = ["auth", "status", "--hostname", "github.com"];

const ALTERNATIVE =
  "or link the pull request through a GitHub App Connection with --connection.";

const ghUnrunnable = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The gh CLI was not found on this Node's PATH or did not answer. Install it and sign in with gh auth login as the user the Node runs as, ${ALTERNATIVE}`,
  );
/**
 * `gh auth status` fails alike when it has no sign-in and when it cannot reach
 * GitHub, and its output carries a token line, so the Node reads neither and
 * names both.
 */
const ghSignInUnconfirmed = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The gh CLI on this Node could not confirm its sign-in to github.com: it is signed out, or it could not reach GitHub. Run gh auth status as the user the Node runs as and sign in with gh auth login if it asks, ${ALTERNATIVE}`,
  );
const hostAuthorityOff = () =>
  makeNodeRuntimeError(
    HOST_AUTHORITY_DISABLED_ERROR_CODE,
    `Reading pull requests through the host's gh CLI needs host authority, which is off on this Node. Its owner turns it on with host_authority = "enabled" under [node] in config.toml and restarts the Node, ${ALTERNATIVE}`,
  );
const unavailable = () => new GithubReadFailure({ reason: "unavailable" });
const pushNeedsHostAuthority = () =>
  makeNodeRuntimeError(
    HOST_AUTHORITY_DISABLED_ERROR_CODE,
    "Pushing a Session's branch through the host's gh CLI needs host authority, which is off on this Node. Its owner turns it on with host_authority = \"enabled\" under [node] in config.toml and restarts the Node.",
  );

/** The variables `gh` gets: the inherited ones the Node has, and the fixed ones. */
export const ghEnvironment = (
  environment: GithubHostInput["environment"],
): Readonly<Record<string, string>> => ({
  ...Object.fromEntries(
    INHERITED_KEYS.flatMap((key) => {
      const value = environment[key];
      return value === undefined ? [] : [[key, value]];
    }),
  ),
  ...FIXED_ENVIRONMENT,
});

type Kept = { readonly bytes: number; readonly chunks: readonly Uint8Array[] };

/** The first `limit` bytes as text, or none when the stream runs past them. */
const collect = <TError>(
  stream: Stream.Stream<Uint8Array, TError>,
  limit: number,
) =>
  stream.pipe(
    Stream.runFold(
      (): Option.Option<Kept> => Option.some({ bytes: 0, chunks: [] }),
      (state, chunk) =>
        Option.flatMap(state, ({ bytes, chunks }) =>
          bytes + chunk.byteLength > limit
            ? Option.none()
            : Option.some({
                bytes: bytes + chunk.byteLength,
                chunks: [...chunks, chunk],
              }),
        ),
    ),
    Effect.map(
      Option.map(({ chunks }) => Buffer.concat(chunks).toString("utf8")),
    ),
  );

/**
 * Why `gh api` refused, from its exit code and the `(HTTP nnn)` it names on
 * standard error; the text itself goes nowhere.
 */
export const failureOfGhExit = (
  exitCode: number,
  stderr: string,
): GithubReadFailure => {
  if (exitCode === SIGN_IN_REQUIRED_EXIT)
    return new GithubReadFailure({ reason: "unauthorized" });
  const status = /\(HTTP (\d{3})\)/u.exec(stderr)?.[1];
  if (status === "429" || /rate limit/iu.test(stderr))
    return new GithubReadFailure({ reason: "rate_limited" });
  if (status === "401" || status === "403")
    return new GithubReadFailure({ reason: "unauthorized" });
  return new GithubReadFailure({
    reason: status === "404" ? "not_found" : "unavailable",
  });
};

/** How the Node runs `gh`: its spawner, the allow-listed environment and each command's time limit. */
type Runner = {
  readonly deadline: Duration.Input;
  readonly environment: Readonly<Record<string, string>>;
  readonly spawner: ChildProcessSpawner["Service"];
};

/** One `gh` run: no shell, the allow-listed environment, no standard input. */
const ghCommand = (
  environment: Readonly<Record<string, string>>,
  arguments_: readonly string[],
  output: "ignore" | "pipe",
) =>
  ChildProcess.make("gh", [...arguments_], {
    cwd: environment.HOME ?? "/",
    env: environment,
    extendEnv: false,
    forceKillAfter: Duration.millis(500),
    stderr: output,
    stdin: "ignore",
    stdout: output,
  });

/** Past the limit the run's scope closes, which ends the `gh` process. */
const withinDeadline = <TValue, TError>(
  runner: Runner,
  effect: Effect.Effect<TValue, TError>,
  orElse: () => TError,
) =>
  effect.pipe(
    Effect.timeoutOrElse({
      duration: runner.deadline,
      orElse: () => Effect.fail(orElse()),
    }),
  );

/** `gh auth status`, its output dropped unread: the exit code alone counts. */
const signInStatus = (runner: Runner): Effect.Effect<void, NodeRuntimeError> =>
  withinDeadline(
    runner,
    runner.spawner
      .spawn(ghCommand(runner.environment, STATUS_ARGUMENTS, "ignore"))
      .pipe(
        Effect.flatMap((handle) => handle.exitCode),
        Effect.scoped,
        Effect.mapError(ghUnrunnable),
      ),
    ghUnrunnable,
  ).pipe(
    Effect.flatMap((exitCode) =>
      Number(exitCode) === 0 ? Effect.void : Effect.fail(ghSignInUnconfirmed()),
    ),
  );

type ApiOutput = readonly [
  stdout: Option.Option<string>,
  stderr: Option.Option<string>,
  exitCode: number,
];

/** Both streams to their bounds and the exit code, read together so neither pipe stalls the other. */
const runApi = (
  { environment, spawner }: Runner,
  path: string,
): Effect.Effect<ApiOutput, GithubReadFailure> =>
  spawner.spawn(ghCommand(environment, [...API_ARGUMENTS, path], "pipe")).pipe(
    Effect.flatMap((handle) =>
      Effect.all(
        [
          collect(handle.stdout, MAX_RESPONSE_BYTES),
          collect(handle.stderr, MAX_ERROR_BYTES),
          Effect.map(handle.exitCode, Number),
        ],
        { concurrency: "unbounded" },
      ),
    ),
    Effect.scoped,
    Effect.mapError(unavailable),
  );

const bodyOf = ([stdout, stderr, exitCode]: ApiOutput) =>
  exitCode === 0
    ? Option.match(stdout, {
        onNone: () => Effect.fail(unavailable()),
        onSome: Effect.succeed,
      })
    : Effect.fail(
        failureOfGhExit(
          exitCode,
          Option.getOrElse(stderr, () => ""),
        ),
      );

/** The one path a rerun POSTs to through `gh`: a job's rerun in a repository. A ship's and a merge's confirmed writes go through `rest`. */
const RERUN_PATH =
  /^\/repos\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}\/)[A-Za-z0-9._-]{1,100}\/actions\/jobs\/[1-9]\d{0,15}\/rerun$/u;

/**
 * `gh api --method POST` to a job's rerun path and nowhere else: any other
 * path fails before `gh` runs. It sends no fields and reads no file.
 */
export const rerunArguments = (path: string): readonly string[] | undefined =>
  RERUN_PATH.test(path)
    ? [...API_ARGUMENTS.map((part) => (part === "GET" ? "POST" : part)), path]
    : undefined;

const rerunText = (
  runner: Runner,
  path: string,
): Effect.Effect<string, GithubReadFailure> => {
  const arguments_ = rerunArguments(path);
  if (arguments_ === undefined) return Effect.fail(unavailable());
  return withinDeadline(
    runner,
    runner.spawner
      .spawn(ghCommand(runner.environment, arguments_, "pipe"))
      .pipe(
        Effect.flatMap((handle) =>
          Effect.all(
            [
              collect(handle.stdout, MAX_RESPONSE_BYTES),
              collect(handle.stderr, MAX_ERROR_BYTES),
              Effect.map(handle.exitCode, Number),
            ],
            { concurrency: "unbounded" },
          ),
        ),
        Effect.scoped,
        Effect.mapError(unavailable),
      ),
    unavailable,
  ).pipe(Effect.flatMap(bodyOf));
};

/**
 * The kept end of `gh`'s output, its standard error read alongside so a full
 * error pipe never stalls the log; a truncated log ends the run before `gh`
 * exits.
 */
const logRunOf = (handle: ChildProcessHandle) =>
  Effect.gen(function* () {
    const stderr = yield* Effect.forkScoped(
      collect(handle.stderr, MAX_ERROR_BYTES),
    );
    const tail = yield* logTailOf(handle.stdout);
    if (tail.truncated) return { tail };
    const [error, exitCode] = yield* Effect.all(
      [Fiber.join(stderr), Effect.map(handle.exitCode, Number)],
      { concurrency: "unbounded" },
    );
    return { exitCode, stderr: error, tail };
  });

const logOutcome = (run: Effect.Success<ReturnType<typeof logRunOf>>) =>
  run.exitCode === undefined || run.exitCode === 0
    ? Effect.succeed(run.tail)
    : Effect.fail(
        failureOfGhExit(
          run.exitCode,
          Option.getOrElse(run.stderr, () => ""),
        ),
      );

/**
 * A job's log through `gh`, which follows the code host's redirect itself.
 * Standard output streams into the kept end; at 8 MiB the run's scope closes,
 * which ends `gh`, so a long log costs no more than its bound.
 */
const logText = (
  runner: Runner,
  path: string,
): Effect.Effect<LogTail, GithubReadFailure> =>
  withinDeadline(
    runner,
    runner.spawner
      .spawn(ghCommand(runner.environment, [...API_ARGUMENTS, path], "pipe"))
      .pipe(
        Effect.flatMap(logRunOf),
        Effect.scoped,
        Effect.mapError(unavailable),
      ),
    unavailable,
  ).pipe(Effect.flatMap(logOutcome));

/** `gh api <path>`: the body when it succeeds within the bounds, else why not. */
const apiText = (
  runner: Runner,
  path: string,
): Effect.Effect<string, GithubReadFailure> =>
  withinDeadline(runner, runApi(runner, path), unavailable).pipe(
    Effect.flatMap(bodyOf),
  );

const ghRead = (reason: GhReadReason) => new GhReadFailure({ reason });

const graphqlErrorsBody = Schema.fromJsonString(
  Schema.Struct({
    errors: Schema.Array(
      Schema.Struct({ type: Schema.optional(Schema.String) }),
    ),
  }),
);

/** The `type` of each GraphQL error the body names; none when the body names none. */
const graphqlErrorTypes = (body: string): readonly string[] =>
  Option.match(Schema.decodeUnknownOption(graphqlErrorsBody)(body), {
    onNone: () => [],
    onSome: ({ errors }) =>
      errors.flatMap(({ type }) => (type === undefined ? [] : [type])),
  });

/** Maps, so a type or status GitHub sends never reads an object's own members. */
const BY_ERROR_TYPE: ReadonlyMap<string, GhReadReason> = new Map([
  ["FORBIDDEN", "forbidden"],
  ["NOT_FOUND", "not_found"],
  ["RATE_LIMITED", "rate_limited"],
]);
const BY_STATUS: ReadonlyMap<string, GhReadReason> = new Map([
  ["401", "signed_out"],
  ["403", "forbidden"],
  ["404", "not_found"],
  ["429", "rate_limited"],
]);

/**
 * Why `gh api graphql` refused: exit 4 is a missing sign-in; then the error
 * types its body names, a rate limit on standard error, and the `(HTTP nnn)`
 * it names there. Neither text goes anywhere.
 */
export const failureOfGraphql = (
  exitCode: number,
  body: string,
  stderr: string,
): GhReadFailure => {
  if (exitCode === SIGN_IN_REQUIRED_EXIT) return ghRead("signed_out");
  const types = graphqlErrorTypes(body);
  if (types.includes("RATE_LIMITED") || /rate limit/iu.test(stderr))
    return ghRead("rate_limited");
  const typed = types.map((type) => BY_ERROR_TYPE.get(type)).find(Boolean);
  const status = /\(HTTP (\d{3})\)/u.exec(stderr)?.[1] ?? "";
  return ghRead(typed ?? BY_STATUS.get(status) ?? "unavailable");
};

const graphqlArguments = (query: string, variables: GhVariables) => [
  "api",
  "graphql",
  "-f",
  `query=${query}`,
  ...Object.entries(variables).flatMap(([name, value]) =>
    typeof value === "number"
      ? ["-F", `${name}=${String(value)}`]
      : ["-f", `${name}=${value}`],
  ),
];

const spawnFailure = (error: PlatformError.PlatformError) =>
  ghRead(error.reason._tag === "NotFound" ? "gh_missing" : "unavailable");

/** Both streams of one `gh` run to their bounds, and its exit code; a missing `gh` fails as `gh_missing`. */
const runPiped = (
  { environment, spawner }: Runner,
  arguments_: readonly string[],
): Effect.Effect<ApiOutput, GhReadFailure> =>
  spawner.spawn(ghCommand(environment, arguments_, "pipe")).pipe(
    Effect.mapError(spawnFailure),
    Effect.flatMap((handle) =>
      Effect.all(
        [
          collect(handle.stdout, MAX_RESPONSE_BYTES),
          collect(handle.stderr, MAX_ERROR_BYTES),
          Effect.map(handle.exitCode, Number),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.mapError(() => ghRead("unavailable"))),
    ),
    Effect.scoped,
  );

/** The body of a run that succeeded within the bounds, else why it did not. */
const graphqlBodyOf = ([stdout, stderr, exitCode]: ApiOutput) => {
  if (exitCode === 0)
    return Option.match(stdout, {
      onNone: () => Effect.fail(ghRead("unavailable")),
      onSome: Effect.succeed,
    });
  return Effect.fail(
    failureOfGraphql(
      exitCode,
      Option.getOrElse(stdout, () => ""),
      Option.getOrElse(stderr, () => ""),
    ),
  );
};

/** `gh api graphql`: the body when it succeeds within the bounds and the time limit, else why not. */
const graphqlText = (
  runner: Runner,
  query: string,
  variables: GhVariables,
): Effect.Effect<string, GhReadFailure> =>
  runPiped(runner, graphqlArguments(query, variables)).pipe(
    Effect.timeoutOrElse({
      duration: runner.deadline,
      orElse: () => Effect.fail(ghRead("unavailable")),
    }),
    Effect.flatMap(graphqlBodyOf),
  );

/** One `gh` run within the time limit; past it, or when it cannot run, why not. */
const runTimed = (runner: Runner, arguments_: readonly string[]) =>
  runPiped(runner, arguments_).pipe(
    Effect.timeoutOrElse({
      duration: runner.deadline,
      orElse: () => Effect.fail(ghRead("unavailable")),
    }),
  );

const WRITE_BY_STATUS: ReadonlyMap<string, GhWriteReason> = new Map([
  ["405", "rejected"],
  ["409", "conflict"],
  ["422", "rejected"],
]);

/** Why `gh api` refused a REST call, from its exit code and the `(HTTP nnn)` it names; the text goes nowhere. */
export const failureOfRest = (
  exitCode: number,
  stderr: string,
): GhWriteFailure => {
  const status = /\(HTTP (\d{3})\)/u.exec(stderr)?.[1] ?? "";
  if (exitCode === SIGN_IN_REQUIRED_EXIT)
    return new GhWriteFailure({ reason: "signed_out" });
  if (status === "429" || /rate limit/iu.test(stderr))
    return new GhWriteFailure({ reason: "rate_limited" });
  return new GhWriteFailure({
    reason:
      WRITE_BY_STATUS.get(status) ?? BY_STATUS.get(status) ?? "unavailable",
  });
};

const restArguments = ({ fields = {}, method, path }: GhRestRequest) => [
  "api",
  "--method",
  method,
  "-H",
  "Accept: application/vnd.github+json",
  "-H",
  "X-GitHub-Api-Version: 2022-11-28",
  path,
  ...Object.entries(fields).flatMap(([name, value]) =>
    typeof value === "string"
      ? ["-f", `${name}=${value}`]
      : ["-F", `${name}=${String(value)}`],
  ),
];

/** `gh api` with a method and fields: the body when it succeeds within the bounds and the time limit. */
const restText = (
  runner: Runner,
  request: GhRestRequest,
): Effect.Effect<string, GhWriteFailure> =>
  runTimed(runner, restArguments(request)).pipe(
    Effect.mapError(({ reason }) => new GhWriteFailure({ reason })),
    Effect.flatMap(([stdout, stderr, exitCode]) =>
      exitCode === 0
        ? Option.match(stdout, {
            onNone: () =>
              Effect.fail(new GhWriteFailure({ reason: "unavailable" })),
            onSome: Effect.succeed,
          })
        : Effect.fail(
            failureOfRest(
              exitCode,
              Option.getOrElse(stderr, () => ""),
            ),
          ),
    ),
  );

/** A push's time limit: a large branch over a slow link still lands. */
const PUSH_DEADLINE_MILLISECONDS = 120_000;

const pushAccessOf = (runner: Runner): GitNetworkAccess => ({
  credentialHelper: "!gh auth git-credential",
  deadlineMilliseconds: PUSH_DEADLINE_MILLISECONDS,
  environment: runner.environment,
  origin: "https://github.com",
});

const AUTH_STATUS_JSON = [...STATUS_ARGUMENTS, "--json", "hosts"];

/**
 * Each status run's time limit: two runs stay inside a client's 5-second
 * request deadline, so the Node answers `unavailable` before the client
 * gives up.
 */
const STATUS_DEADLINE = "2 seconds";

/** The sign-in `gh auth status --json hosts` reports; a `gh` that refuses `--json` is out of date. */
const signInOf =
  (runner: Runner) =>
  (version: string | undefined): Effect.Effect<SupportedProvider> =>
    runTimed(runner, AUTH_STATUS_JSON).pipe(
      Effect.map(([stdout, stderr]) =>
        Option.match(Option.flatMap(stdout, accountsOfAuthStatus), {
          onNone: () =>
            githubProvider(
              /unknown flag/iu.test(Option.getOrElse(stderr, () => ""))
                ? "tool_outdated"
                : "unavailable",
              version,
            ),
          onSome: (accounts) => providerOfAccounts(version, accounts),
        }),
      ),
      Effect.catch(() =>
        Effect.succeed(githubProvider("unavailable", version)),
      ),
    );

/**
 * Where GitHub stands on this Node: `gh --version`, then its sign-in as
 * JSON. Neither run asks for a token; the Node keeps the version, the
 * logins, the hosts and the scopes, and nothing else.
 */
const statusOf = (runner: Runner): Effect.Effect<SupportedProvider> =>
  runTimed(runner, ["--version"]).pipe(
    Effect.flatMap(([stdout, , exitCode]) =>
      exitCode === 0
        ? signInOf(runner)(ghVersionOf(Option.getOrElse(stdout, () => "")))
        : Effect.succeed(githubProvider("unavailable")),
    ),
    Effect.catch(({ reason }) =>
      Effect.succeed(
        githubProvider(
          reason === "gh_missing" ? "tool_missing" : "unavailable",
        ),
      ),
    ),
  );

/**
 * The reader's two checks of `gh` itself: `ready` before a link, and the
 * status within its own limit. With host authority off neither runs `gh`.
 */
const checksFor = (
  input: GithubHostInput,
  runner: Runner,
): Pick<GithubHostReader, "pushAccess" | "ready" | "status"> =>
  input.hostAuthority === "enabled"
    ? {
        pushAccess: signInStatus(runner).pipe(Effect.as(pushAccessOf(runner))),
        ready: signInStatus(runner),
        status: statusOf({
          ...runner,
          deadline: input.deadline ?? STATUS_DEADLINE,
        }),
      }
    : {
        pushAccess: Effect.fail(pushNeedsHostAuthority()),
        ready: Effect.fail(hostAuthorityOff()),
        status: Effect.succeed(githubProvider("host_authority_off")),
      };

/**
 * How long `gh`'s sign-in rests after a rate limit, the limits GitHub set in a
 * row, and a count of every change, so a read that started before another
 * read moved the rest leaves it unchanged.
 */
type Rest = {
  readonly changes: number;
  readonly strikes: number;
  readonly untilMilliseconds: number;
};

const restAfterLimit =
  (started: number, now: number) =>
  (rest: Rest): Rest =>
    rest.changes === started
      ? {
          changes: rest.changes + 1,
          strikes: rest.strikes + 1,
          untilMilliseconds:
            now +
            Math.min(2 ** (rest.strikes + 1), MAX_BACKOFF_INTERVALS) *
              POLL_INTERVAL_SECONDS *
              1000,
        }
      : rest;

const restAfterAnswer =
  (started: number) =>
  (rest: Rest): Rest =>
    rest.changes === started && rest.strikes > 0
      ? { changes: rest.changes + 1, strikes: 0, untilMilliseconds: 0 }
      : rest;

/**
 * One rest for every read through `gh`, the watcher's and the code host
 * lists', since they spend the same sign-in's rate limit. While it rests a
 * read fails at once as rate limited and runs no `gh`; a limited read doubles
 * the rest (2, 4, 8 and at most 16 poll intervals), and a read that answers
 * ends it. Reads that ran together count as one limit.
 */
const makeRateGate = Effect.gen(function* () {
  const rest = yield* Ref.make<Rest>({
    changes: 0,
    strikes: 0,
    untilMilliseconds: 0,
  });
  return <TValue, TError>(
    read: Effect.Effect<TValue, TError>,
    limited: () => TError,
    isLimited: (error: TError) => boolean,
  ): Effect.Effect<TValue, TError> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const { changes, untilMilliseconds } = yield* Ref.get(rest);
      if (now < untilMilliseconds) return yield* Effect.fail(limited());
      return yield* read.pipe(
        Effect.tap(() => Ref.update(rest, restAfterAnswer(changes))),
        Effect.tapError((error) =>
          isLimited(error)
            ? Effect.flatMap(Clock.currentTimeMillis, (at) =>
                Ref.update(rest, restAfterLimit(changes, at)),
              )
            : Effect.void,
        ),
      );
    });
});

/** GraphQL reads through `gh`, behind the shared rest; none while host authority is off. */
const graphqlFor =
  (
    enabled: boolean,
    runner: Runner,
    gated: Effect.Success<typeof makeRateGate>,
  ): GithubHostReader["graphql"] =>
  (query, variables) =>
    enabled
      ? gated(
          graphqlText(runner, query, variables),
          () => ghRead("rate_limited"),
          ({ reason }) => reason === "rate_limited",
        )
      : Effect.fail(ghRead("host_authority_off"));

/** REST calls through `gh`, behind the same rest as every read; none while host authority is off. */
const restFor =
  (
    enabled: boolean,
    runner: Runner,
    gated: Effect.Success<typeof makeRateGate>,
  ): GithubHostReader["rest"] =>
  (request) =>
    enabled
      ? gated(
          restText(runner, request),
          () => new GhWriteFailure({ reason: "rate_limited" }),
          ({ reason }) => reason === "rate_limited",
        )
      : Effect.fail(new GhWriteFailure({ reason: "host_authority_off" }));

/**
 * Reads through the host's `gh` as a subprocess of the Node's spawner, each
 * command bounded in bytes and time, and refuses while host authority is
 * off. The Node never asks `gh` for its token.
 */
/** One `gh` run behind the reader's shared rate gate. */
type Gated = <TValue>(
  run: Effect.Effect<TValue, GithubReadFailure>,
) => Effect.Effect<TValue, GithubReadFailure>;

/** Reads behind the gate: a refused rate starts its rest, and a resting gate refuses as rate limited. */
const gatedReads =
  (gated: Effect.Success<typeof makeRateGate>): Gated =>
  (run) =>
    gated(
      run,
      () => new GithubReadFailure({ reason: "rate_limited" }),
      ({ reason }) => reason === "rate_limited",
    );

/** A pull request's checks through `gh`: its head's runs, a job's log and a job's rerun. */
const hostChecks = (runner: Runner, gatedWith: Gated): CodeHostChecks => ({
  headChecks: (target) =>
    readHeadChecksWith((path) => gatedWith(apiText(runner, path)), target),
  readLog: (repository, jobId) =>
    gatedWith(logText(runner, jobPath(repository, jobId, "logs"))),
  rerun: (repository, jobId) =>
    gatedWith(rerunText(runner, jobPath(repository, jobId, "rerun"))).pipe(
      Effect.asVoid,
    ),
});

const refusedRead = () =>
  Effect.fail(new GithubReadFailure({ reason: "unauthorized" }));

/** Host authority is off: `gh` runs for no pull request's checks. */
const REFUSED_CHECKS: CodeHostChecks = {
  headChecks: refusedRead,
  readLog: refusedRead,
  rerun: refusedRead,
};

export const makeGithubHostClient = Effect.fn("Github.makeHostClient")(
  function* (input: GithubHostInput) {
    const runner: Runner = {
      deadline: input.deadline ?? REQUEST_DEADLINE,
      environment: ghEnvironment(input.environment),
      spawner: yield* ChildProcessSpawner,
    };
    const enabled = input.hostAuthority === "enabled";
    const gated = yield* makeRateGate;
    const gatedWith = gatedReads(gated);
    const gatedApi = (path: string) => gatedWith(apiText(runner, path));
    const checks = enabled ? hostChecks(runner, gatedWith) : REFUSED_CHECKS;
    return GithubHostClient.of({
      checks,
      graphql: graphqlFor(enabled, runner, gated),
      readPullRequest: (target) =>
        enabled
          ? readPullRequestWith(gatedApi, target)
          : Effect.fail(new GithubReadFailure({ reason: "unauthorized" })),
      rest: restFor(enabled, runner, gated),
      ...checksFor(input, runner),
    });
  },
);

/** The host's `gh` reader over the Node's process spawner. */
export const githubHostClientLayer = (
  input: GithubHostInput,
): Layer.Layer<GithubHostClient, never, ChildProcessSpawner> =>
  Layer.effect(GithubHostClient, makeGithubHostClient(input));
