import { HOST_AUTHORITY_DISABLED_ERROR_CODE } from "@maiaos/protocol";
import { Context, Duration, Effect, Layer, Option, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { HostAuthoritySetting } from "../../session/host-authority/index.js";
import {
  type GithubClient,
  GithubReadFailure,
  MAX_RESPONSE_BYTES,
  readPullRequestWith,
  REQUEST_DEADLINE,
} from "../index.js";

/** Reads pull requests through the host's own signed-in `gh` CLI (D-461). */
export type GithubHostReader = GithubClient & {
  /**
   * Succeeds when the Node may read through `gh`: host authority is on, and
   * `gh auth status` succeeds. Fails naming what is missing.
   */
  readonly ready: Effect.Effect<void, NodeRuntimeError>;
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

/** `gh api <path>`: the body when it succeeds within the bounds, else why not. */
const apiText = (
  runner: Runner,
  path: string,
): Effect.Effect<string, GithubReadFailure> =>
  withinDeadline(runner, runApi(runner, path), unavailable).pipe(
    Effect.flatMap(bodyOf),
  );

/**
 * Reads through the host's `gh` as a subprocess of the Node's spawner, each
 * command bounded in bytes and time, and refuses while host authority is
 * off. The Node never asks `gh` for its token.
 */
export const makeGithubHostClient = Effect.fn("Github.makeHostClient")(
  function* (input: GithubHostInput) {
    const runner: Runner = {
      deadline: input.deadline ?? REQUEST_DEADLINE,
      environment: ghEnvironment(input.environment),
      spawner: yield* ChildProcessSpawner,
    };
    const enabled = input.hostAuthority === "enabled";
    return GithubHostClient.of({
      readPullRequest: (target) =>
        enabled
          ? readPullRequestWith((path) => apiText(runner, path), target)
          : Effect.fail(new GithubReadFailure({ reason: "unauthorized" })),
      ready: enabled ? signInStatus(runner) : Effect.fail(hostAuthorityOff()),
    });
  },
);

/** The host's `gh` reader over the Node's process spawner. */
export const githubHostClientLayer = (
  input: GithubHostInput,
): Layer.Layer<GithubHostClient, never, ChildProcessSpawner> =>
  Layer.effect(GithubHostClient, makeGithubHostClient(input));
