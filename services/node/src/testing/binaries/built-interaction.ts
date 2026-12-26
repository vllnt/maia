import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import type { LocalNodeClient } from "@maiaos/sdk";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { expect } from "vitest";

import {
  assertDiagnosticSecretsAbsent,
  captureCliOutput,
  spoolDiagnostics,
} from "./built-cli-output.js";
import { builtNodeHomeEnvironment } from "./built-node-environment.js";

export const interactionTestProfile = "built-interactions";
export const interactionTestPlatform = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);
const nodeBin = fileURLToPath(
  new URL("../../../dist/bin/maia-node.mjs", import.meta.url),
);
const cliBin = fileURLToPath(
  new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
export const interactionTestEnvironment = (root: string) =>
  Object.fromEntries([
    ["HOME", root],
    ["USERPROFILE", root],
    ["TMPDIR", root],
    ["MAIA_TEST_MODE", "1"],
    ...Object.entries(builtNodeHomeEnvironment(`${root}/.maia`, root)),
    ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE", "1"],
    ["PATH", `${dirname(process.execPath)}:/usr/bin:/bin`],
  ]);
const nodeProcess = (root: string) =>
  ChildProcess.make(
    process.execPath,
    [nodeBin, "--desktop", "--profile", interactionTestProfile, "--json"],
    {
      cwd: root,
      env: interactionTestEnvironment(root),
      extendEnv: false,
      forceKillAfter: "1 second",
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
    },
  );
const readyWithinDeadline = (
  ready: Deferred.Deferred<true>,
  handle: Effect.Success<ReturnType<typeof nodeProcess>>,
) =>
  Deferred.await(ready).pipe(
    Effect.raceFirst(
      handle.exitCode.pipe(
        Effect.flatMap(() =>
          Effect.fail(new Error("Built Node exited before readiness.")),
        ),
      ),
    ),
    Effect.timeout("8 seconds"),
  );
export const startInteractionTestNode = (root: string, tag: string) =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<true>();
    const handle = yield* nodeProcess(root);
    const stdoutPath = `${root}/${tag}-stdout.log`;
    const stderrPath = `${root}/${tag}-stderr.log`;
    const stdout = yield* spoolDiagnostics(handle.stdout, stdoutPath, (tail) =>
      tail.includes('"maia.node-api.ready"')
        ? Deferred.succeed(ready, true)
        : Effect.void,
    ).pipe(Effect.forkScoped);
    const stderr = yield* spoolDiagnostics(handle.stderr, stderrPath).pipe(
      Effect.forkScoped,
    );
    yield* readyWithinDeadline(ready, handle);
    return { handle, stderr, stderrPath, stdout, stdoutPath };
  });
export const stopInteractionTestNode = (
  node: Effect.Success<ReturnType<typeof startInteractionTestNode>>,
  client: LocalNodeClient,
  secrets: readonly string[],
) =>
  Effect.gen(function* () {
    yield* Effect.tryPromise((signal) =>
      client.shutdown({ messageId: "request_shutdown", signal }),
    );
    expect(
      Number(yield* node.handle.exitCode.pipe(Effect.timeout("8 seconds"))),
    ).toBe(0);
    yield* Fiber.join(node.stdout);
    yield* Fiber.join(node.stderr);
    const fs = yield* FileSystem.FileSystem;
    yield* Effect.forEach([node.stdoutPath, node.stderrPath], (path) =>
      assertDiagnosticSecretsAbsent(fs.stream(path), secrets),
    );
  });

/**
 * One CLI call: its arguments, piped input, extra variables such as a Session
 * credential, and its deadline in milliseconds (8 s unless it says).
 */
type CliCall = {
  readonly argv: readonly string[];
  readonly deadlineMs?: number;
  readonly environment?: Readonly<Record<string, string>>;
  readonly input?: unknown;
};
/** Flags that read their own stdin, so the harness adds no `--input-stdin`. */
const NAMED_STDIN = [
  "--api-key-stdin",
  "--code-stdin",
  "--confirm-stdin",
  "--prompt-stdin",
];
/** Flags whose stdin is plain text. */
const TEXT_STDIN = ["--code-stdin", "--prompt-stdin"];

/** A prompt or a pairing code goes in as text; every other input goes in as JSON. */
const stdinBytes = (argv: readonly string[], input: unknown) =>
  Buffer.from(
    TEXT_STDIN.some((flag) => argv.includes(flag))
      ? String(input)
      : JSON.stringify(input),
  );

const cliProcess = (root: string, call: CliCall) => {
  const { argv, environment, input } = call;
  return ChildProcess.make(
    process.execPath,
    [
      cliBin,
      "--profile",
      interactionTestProfile,
      ...argv,
      ...(input === undefined || NAMED_STDIN.some((flag) => argv.includes(flag))
        ? []
        : ["--input-stdin"]),
      "--json",
    ],
    {
      cwd: root,
      env: { ...interactionTestEnvironment(root), ...environment },
      extendEnv: false,
      forceKillAfter: "1 second",
      stderr: "pipe",
      stdin:
        input === undefined ? "ignore" : Stream.make(stdinBytes(argv, input)),
      stdout: "pipe",
    },
  );
};
type CliOutput = {
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;
};
const measureCli = (
  command: string,
  run: { readonly deadlineMs: number; readonly started: number },
  output: CliOutput,
) =>
  Effect.gen(function* () {
    const elapsedMs = (yield* Clock.currentTimeMillis) - run.started;
    const measurement = {
      code: output.code,
      command,
      elapsedMs,
      stderrBytes: Buffer.byteLength(output.stderr),
      stdoutBytes: Buffer.byteLength(output.stdout),
    };
    yield* Effect.logInfo("built-interaction-cli", measurement);
    expect(measurement.stderrBytes).toBeLessThanOrEqual(768);
    expect(measurement.stdoutBytes).toBeLessThanOrEqual(66_000);
    expect(elapsedMs).toBeLessThan(run.deadlineMs);
    return output;
  });
export const runInteractionTestCliWith = (root: string, call: CliCall) => {
  const { argv, deadlineMs = 8000 } = call;
  return Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const handle = yield* cliProcess(root, call);
    const [stdout, stderr, code] = yield* Effect.all(
      [
        captureCliOutput(handle.stdout, "interaction CLI stdout"),
        captureCliOutput(handle.stderr, "interaction CLI stderr"),
        handle.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    return yield* measureCli(
      argv.slice(0, 2).join(" "),
      { deadlineMs, started },
      { code: Number(code), stderr, stdout },
    );
  }).pipe(Effect.scoped, Effect.timeout(Duration.millis(deadlineMs)));
};
export const runInteractionTestCli = (
  root: string,
  argv: readonly string[],
  input?: unknown,
) => runInteractionTestCliWith(root, { argv, input });
export const interactionCliResult = (output: CliOutput): unknown => {
  if (output.code !== 0) expect(output.code).toBe(0);
  expect(output.stderr).toBe("");
  return (
    JSON.parse(output.stdout) as {
      readonly result: { readonly result: unknown };
    }
  ).result.result;
};
export const interactionCliError = (output: CliOutput): string => {
  expect(output.code).not.toBe(0);
  expect(output.stdout).toBe("");
  return (
    JSON.parse(output.stderr) as { readonly error: { readonly code: string } }
  ).error.code;
};

const repositoryCommands = [
  ["init", "-b", "main"],
  ["add", "README.md"],
  [
    "-c",
    "user.name=Maia Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-m",
    "Create disposable fixture",
  ],
] as const;

/** Runs `/usr/bin/git` in the fixture repository, with no hooks or upkeep. */
export const gitCommand = (root: string, arguments_: readonly string[]) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(
      "/usr/bin/git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "maintenance.auto=false",
        "-c",
        "gc.auto=0",
        ...arguments_,
      ],
      {
        cwd: `${root}/repository`,
        env: interactionTestEnvironment(root),
        extendEnv: false,
        forceKillAfter: "1 second",
        stderr: "ignore",
        stdin: "ignore",
        stdout: "ignore",
      },
    );
    expect(Number(yield* handle.exitCode)).toBe(0);
  }).pipe(Effect.scoped, Effect.timeout("8 seconds"));
export const createInteractionTestRepository = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const repository = `${root}/repository`;
    yield* fs.makeDirectory(repository);
    yield* fs.writeFileString(
      `${repository}/README.md`,
      "# Disposable interaction fixture\n",
    );
    yield* Effect.forEach(repositoryCommands, (arguments_) =>
      gitCommand(root, arguments_),
    );
    return repository;
  });
