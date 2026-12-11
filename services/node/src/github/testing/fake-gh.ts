import {
  Deferred,
  Effect,
  Layer,
  PlatformError,
  Redacted,
  Sink,
  Stream,
} from "effect";
import * as Spawner from "effect/process/ChildProcessSpawner";

import {
  answerJob,
  answerRead,
  type FakeHostState,
  initialHostState,
  routeOf,
} from "./fake-host.js";

/** One `gh` the Node ran: its program, its arguments and the environment it got. */
export type GhRun = {
  readonly args: readonly string[];
  readonly command: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** What the Node asked for each stream. */
  readonly stdout: unknown;
};

/** What one `gh` run printed and how it exited. */
export type GhAnswer = {
  readonly exitCode: number;
  readonly stderr?: string;
  readonly stdout?: string;
};

/** What the fake `gh` does; a test changes it between polls. */
export type FakeGhState = {
  /** Answers every `gh api` run with this exit and standard error instead of the host. */
  apiFailure?: { readonly exitCode: number; readonly stderr: string };
  /**
   * Answers each `gh api graphql` run from its query and variables, with the
   * exit, body and standard error `gh` would give; absent, `gh` answers 500.
   */
  graphql?: (request: {
    readonly query: string;
    readonly variables: Readonly<Record<string, string>>;
  }) => GhAnswer;
  /** Runs before each `gh api graphql` answers, so a test can hold reads in flight together. */
  hold?: Effect.Effect<void>;
  /** The pull request, checks, comments and reviews `gh api` reads. */
  readonly host: FakeHostState;
  /**
   * A log run whose standard error fills its pipe: `gh` ends its standard
   * output after a reader drains its standard error.
   */
  logStderrFirst?: boolean;
  /** No `gh` on the PATH: every spawn fails as a missing file does. */
  missing: boolean;
  /** An older `gh` refuses `auth status --json` as an unknown flag. */
  outdated: boolean;
  /** Whether `gh auth status` succeeds, and whether its JSON lists a working github.com sign-in. */
  signedIn: boolean;
  /** What `gh --version` names. */
  version: string;
};

/** What `gh auth status --json hosts` prints: the signed-in account, with a token source a test checks never leaves the Node. */
const authStatusJson = (signedIn: boolean) =>
  JSON.stringify({
    hosts: signedIn
      ? {
          ["github.com"]: [
            {
              active: true,
              gitProtocol: "https",
              host: "github.com",
              login: "example-user",
              scopes: "gist, read:org, repo, workflow",
              state: "success",
              tokenSource: "$HOME/.config/gh/hosts.yml",
            },
            {
              active: false,
              host: "github.com",
              login: "example-bot",
              scopes: "",
              state: "error",
              tokenSource: "keyring",
            },
          ],
        }
      : {},
  });

const authRun = (state: FakeGhState, arguments_: readonly string[]) => {
  if (!arguments_.includes("--json"))
    return finished(state.signedIn ? 0 : 1, "", "");
  return state.outdated
    ? finished(1, "", "unknown flag: --json\n")
    : finished(0, authStatusJson(state.signedIn), "");
};

/** Text in 64 KiB chunks, as a pipe delivers a long output. */
const bytes = (text: string) => {
  const encoded = new TextEncoder().encode(text);
  return Stream.fromIterable(
    Array.from(
      { length: Math.max(1, Math.ceil(encoded.byteLength / 65_536)) },
      (_, index) => encoded.subarray(index * 65_536, (index + 1) * 65_536),
    ),
  );
};

const finished = (exitCode: number, stdout: string, stderr: string) =>
  Spawner.makeHandle({
    all: Stream.empty,
    exitCode: Effect.succeed(Spawner.ExitCode(exitCode)),
    exitStatus: Effect.succeed<Spawner.ExitStatus>({
      _tag: "Exited",
      code: Spawner.ExitCode(exitCode),
    }),
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    pid: Spawner.ProcessId(1),
    stderr: bytes(stderr),
    stdin: Sink.drain,
    stdout: bytes(stdout),
    unref: Effect.succeed(Effect.void),
  });

/** A run whose standard output waits until a reader drains its standard error. */
const stderrFirst = (stdout: string, stderr: string) =>
  Effect.map(Deferred.make<boolean>(), (drained) =>
    Spawner.makeHandle({
      all: Stream.empty,
      exitCode: Effect.succeed(Spawner.ExitCode(0)),
      exitStatus: Effect.succeed<Spawner.ExitStatus>({
        _tag: "Exited",
        code: Spawner.ExitCode(0),
      }),
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
      isRunning: Effect.succeed(false),
      kill: () => Effect.void,
      pid: Spawner.ProcessId(1),
      stderr: bytes(stderr).pipe(
        Stream.ensuring(Deferred.succeed(drained, true)),
      ),
      stdin: Sink.drain,
      stdout: Stream.concat(
        Stream.fromEffectDrain(Deferred.await(drained)),
        bytes(stdout),
      ),
      unref: Effect.succeed(Effect.void),
    }),
  );

/** A job's log, which `gh` follows the redirect of itself, or its rerun. */
const jobRun = (
  state: FakeGhState,
  route: "job-logs" | "job-rerun",
  path: string,
) => {
  const answer = answerJob(state.host, route, path);
  if (answer.status === 302) {
    const text = state.host.logs[Number(/jobs\/(\d+)\//u.exec(path)?.[1])];
    return state.logStderrFirst === true
      ? stderrFirst(text ?? "", "progress\n")
      : Effect.succeed(finished(0, text ?? "", ""));
  }
  return Effect.succeed(
    answer.status === 404
      ? finished(1, "", "gh: Not Found (HTTP 404)\n")
      : finished(0, "", ""),
  );
};

/** How `gh api` reports a refused request: the body on stdout, the status on stderr. */
const apiRun = (state: FakeGhState, arguments_: readonly string[]) => {
  if (state.apiFailure !== undefined)
    return Effect.succeed(
      finished(state.apiFailure.exitCode, "", state.apiFailure.stderr),
    );
  const path = arguments_.at(-1) ?? "";
  const method = arguments_[arguments_.indexOf("--method") + 1] ?? "GET";
  const url = new URL(`https://api.github.com${path}`);
  const route = routeOf(method, url.pathname);
  if (route === "job-logs" || route === "job-rerun")
    return jobRun(state, route, url.pathname);
  const answer =
    route === undefined || route === "token" || route === "log-blob"
      ? { body: { message: "Not Found" }, status: 404 }
      : answerRead(state.host, route, url);
  const body = JSON.stringify(answer.body);
  return Effect.succeed(
    answer.status < 300
      ? finished(0, body, "")
      : finished(1, body, `gh: Not Found (HTTP ${String(answer.status)})\n`),
  );
};

/** The query and the variables of a `gh api graphql` run, from its `-f` and `-F` pairs. */
const graphqlRequestOf = (arguments_: readonly string[]) => {
  const pairs = arguments_.flatMap((argument, index) =>
    arguments_[index - 1] === "-f" || arguments_[index - 1] === "-F"
      ? [argument]
      : [],
  );
  const fields = Object.fromEntries(
    pairs.map((pair) => {
      const equals = pair.indexOf("=");
      return [pair.slice(0, equals), pair.slice(equals + 1)];
    }),
  );
  const { query = "", ...variables } = fields;
  return { query, variables };
};

const graphqlRun = (state: FakeGhState, arguments_: readonly string[]) => {
  const answer = state.graphql?.(graphqlRequestOf(arguments_)) ?? {
    exitCode: 1,
    stderr: "gh: Server Error (HTTP 500)\n",
  };
  return finished(answer.exitCode, answer.stdout ?? "", answer.stderr ?? "");
};

const missingGh = () =>
  PlatformError.systemError({
    _tag: "NotFound",
    method: "spawn",
    module: "ChildProcess",
  });

/** A command word as the process sees it: a redacted word's own value. */
const plainWord = (word: Redacted.Redacted | string): string =>
  Redacted.isRedacted(word) ? Redacted.value(word) : word;

/** The answer to one run, from the state: missing, the version, sign-in, a REST read or a GraphQL read. */
const answerOf = (state: FakeGhState, arguments_: readonly string[]) => {
  if (state.missing) return Effect.fail(missingGh());
  if (arguments_[0] === "--version")
    return Effect.succeed(
      finished(0, `gh version ${state.version} (2026-09-30)\n`, ""),
    );
  if (arguments_[0] === "auth")
    return Effect.succeed(authRun(state, arguments_));
  if (arguments_[1] !== "graphql") return apiRun(state, arguments_);
  return Effect.map(state.hold ?? Effect.void, () =>
    graphqlRun(state, arguments_),
  );
};

/** Records the run, then answers it from the state. */
const spawnerOver = (state: FakeGhState, runs: GhRun[]) =>
  Spawner.make((command) =>
    Effect.suspend(() => {
      if (command._tag !== "StandardCommand")
        return Effect.die("The Node runs gh as one command, never a pipeline.");
      const arguments_ = command.args.map(plainWord);
      runs.push({
        args: arguments_,
        command: command.command,
        env: Object.fromEntries(
          Object.entries(command.options.env ?? {}).map(([name, value]) => [
            name,
            value === undefined ? undefined : plainWord(value),
          ]),
        ),
        stdout: command.options.stdout,
      });
      return answerOf(state, arguments_);
    }),
  );

/**
 * A `gh` CLI over the fake host's state. `gh auth status` answers by
 * `signedIn`; `gh api <path>` answers the host's read for the path. It records
 * every run with the environment the Node passed.
 */
export const makeFakeGh = () => {
  const runs: GhRun[] = [];
  const state: FakeGhState = {
    host: initialHostState(),
    missing: false,
    outdated: false,
    signedIn: true,
    version: "2.102.0",
  };
  return {
    layer: Layer.succeed(Spawner.ChildProcessSpawner, spawnerOver(state, runs)),
    runs,
    state,
  };
};
