import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { Config, Duration, Effect, Layer, Option, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { resolveHarnessExecutable } from "../../harness/installed/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import { actionFailed } from "./driver.js";
import {
  type BrowserAutomation,
  type BrowserAutomationLimits,
  type BrowserAutomationTarget,
  DAEMON_SESSION,
  type Run,
} from "./external-driver.js";
export {
  actionBatch,
  type BrowserAutomation,
  type BrowserAutomationLimits,
  type BrowserAutomationTarget,
  openAutomationDriver,
} from "./external-driver.js";

/** The external browser automation CLI the Node drives, by its executable name, and the one release it accepts. */
export const BROWSER_AUTOMATION_EXECUTABLE = "agent-browser";
export const BROWSER_AUTOMATION_VERSION = "0.45.0";

/** The Node refuses output past this: a snapshot's JSON carries its tree and every ref. */
const MAX_OUTPUT_BYTES = 4 * 1024 ** 2;

/** Every variable the CLI sees: a private home and socket directory, no user config, no version check. */
const daemonEnvironment = (
  target: BrowserAutomationTarget,
  limits: BrowserAutomationLimits,
  inherited: Readonly<Record<string, string>>,
): Record<string, string> => ({
  ...inherited,
  ["AGENT_BROWSER_DEFAULT_TIMEOUT"]: String(limits.actionTimeoutMilliseconds),
  ["AGENT_BROWSER_IDLE_TIMEOUT_MS"]: String(limits.idleMilliseconds + 60_000),
  ["AGENT_BROWSER_NO_VERSION_CHECK"]: "1",
  ["AGENT_BROWSER_SOCKET_DIR"]: target.directory,
  ["HOME"]: target.directory,
  ["TMPDIR"]: target.directory,
});

const INHERITED_NAMES = ["LANG", "PATH"] as const;

const inheritedEnvironment: Effect.Effect<Record<string, string>> = Effect.map(
  Effect.forEach(INHERITED_NAMES, (name) =>
    Effect.map(
      Effect.orElseSucceed(Config.option(Config.String(name)), Option.none),
      (value) => (Option.isSome(value) ? [[name, value.value] as const] : []),
    ),
  ),
  (pairs) => Object.fromEntries(pairs.flat()),
);

const couldNotRun = (): NodeRuntimeError =>
  actionFailed("The browser automation could not run.");

type Collected = {
  readonly bytes: number;
  readonly chunks: readonly Uint8Array[];
};

const collectChunk = (collected: Collected, chunk: Uint8Array) =>
  collected.bytes + chunk.byteLength > MAX_OUTPUT_BYTES
    ? Effect.fail(
        actionFailed("The browser automation output was over its limit."),
      )
    : Effect.succeed({
        bytes: collected.bytes + chunk.byteLength,
        chunks: [...collected.chunks, chunk],
      });

const collect = (stream: Stream.Stream<Uint8Array, unknown>) =>
  stream.pipe(
    Stream.mapError(couldNotRun),
    Stream.runFoldEffect(
      (): Collected => ({ bytes: 0, chunks: [] }),
      collectChunk,
    ),
    Effect.map(({ chunks }) => Buffer.concat(chunks).toString("utf8")),
  );

type Invocation = {
  readonly arguments_: readonly string[];
  readonly cwd: string;
  readonly deadline: Duration.Input;
  readonly environment: Record<string, string>;
  readonly stdin?: string;
};

const commandOf = (executable: string, invocation: Invocation) =>
  ChildProcess.make(executable, [...invocation.arguments_], {
    cwd: invocation.cwd,
    env: invocation.environment,
    extendEnv: false,
    forceKillAfter: Duration.seconds(2),
    stderr: "ignore",
    stdin:
      invocation.stdin === undefined
        ? "ignore"
        : Stream.make(new TextEncoder().encode(invocation.stdin)),
  });

/** Runs one command to its end within its deadline, through the Node's process spawner. */
const runWith =
  (spawner: ChildProcessSpawner["Service"], executable: string) =>
  (invocation: Invocation): Effect.Effect<Run, NodeRuntimeError> =>
    spawner.spawn(commandOf(executable, invocation)).pipe(
      Effect.mapError(couldNotRun),
      Effect.flatMap((handle) =>
        Effect.all(
          [
            collect(handle.stdout),
            Effect.mapError(handle.exitCode, couldNotRun),
          ],
          { concurrency: "unbounded" },
        ),
      ),
      Effect.scoped,
      Effect.map(([stdout, exitCode]) => ({
        exitCode: Number(exitCode),
        stdout,
      })),
      Effect.timeoutOrElse({
        duration: invocation.deadline,
        orElse: () =>
          Effect.fail(actionFailed("The browser automation timed out.")),
      }),
    );

const makeAutomation = (
  spawner: ChildProcessSpawner["Service"],
  executable: string,
  inherited: Readonly<Record<string, string>>,
): BrowserAutomation => {
  const run = runWith(spawner, executable);
  return {
    run: (target, limits, command) =>
      run({
        arguments_: [
          "--session",
          DAEMON_SESSION,
          "--cdp",
          target.endpoint,
          "--json",
          ...command.arguments_,
        ],
        cwd: target.directory,
        deadline: Duration.millis(limits.actionTimeoutMilliseconds + 5000),
        environment: daemonEnvironment(target, limits, inherited),
        ...(command.input === undefined ? {} : { stdin: command.input }),
      }),
  };
};

const platformLayer = Layer.provideMerge(
  NodeChildProcessSpawner.layer,
  Layer.merge(NodeFileSystem.layer, NodePath.layer),
);

/**
 * The automation CLI when the first `agent-browser` on `searchPath` is the
 * pinned release; none otherwise, and the Node uses its built-in driver.
 */
export const detectBrowserAutomation = (
  searchPath: string,
): Effect.Effect<Option.Option<BrowserAutomation>> =>
  Effect.gen(function* () {
    const resolution = yield* resolveHarnessExecutable(
      { executableNames: [BROWSER_AUTOMATION_EXECUTABLE] },
      searchPath,
    );
    if (resolution.state !== "resolved") return Option.none();
    const executable = resolution.executable.path;
    const spawner = yield* ChildProcessSpawner;
    const inherited = yield* inheritedEnvironment;
    const version = yield* runWith(
      spawner,
      executable,
    )({
      arguments_: ["--version"],
      cwd: "/",
      deadline: Duration.seconds(10),
      environment: inherited,
    }).pipe(Effect.option);
    const expected = `${BROWSER_AUTOMATION_EXECUTABLE} ${BROWSER_AUTOMATION_VERSION}`;
    return Option.filter(
      version,
      ({ exitCode, stdout }) => exitCode === 0 && stdout.trim() === expected,
    ).pipe(Option.as(makeAutomation(spawner, executable, inherited)));
  }).pipe(Effect.provide(platformLayer));

/** The Node's PATH as it started; the Node reads it once. */
export const nodeSearchPath: Effect.Effect<string> = Effect.orElseSucceed(
  Config.String("PATH"),
  () => "",
);
