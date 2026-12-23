import { type Duration, Effect, type PlatformError, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import {
  type ChildProcessHandle,
  ChildProcessSpawner,
} from "effect/process/ChildProcessSpawner";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

const MAX_KEPT_BYTES = 64 * 1024;

export type ProcessResult = {
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
};

type Kept = { readonly bytes: number; readonly chunks: readonly Uint8Array[] };

const keepFirst = (kept: Kept, chunk: Uint8Array): Kept => {
  const room = MAX_KEPT_BYTES - kept.bytes;
  return room <= 0
    ? kept
    : {
        bytes: kept.bytes + Math.min(room, chunk.byteLength),
        chunks: [...kept.chunks, chunk.subarray(0, room)],
      };
};

/** Reads the whole stream, keeping the first 64 KiB so a chatty tool cannot fill memory. */
const collect = (
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
) =>
  stream.pipe(
    Stream.runFold((): Kept => ({ bytes: 0, chunks: [] }), keepFirst),
    Effect.map(({ chunks }) => Buffer.concat(chunks).toString("utf8")),
  );

const collectRun = (handle: ChildProcessHandle) =>
  Effect.all(
    [collect(handle.stdout), collect(handle.stderr), handle.exitCode],
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(([stdout, stderr, exitCode]) => ({
      exitCode: Number(exitCode),
      stderr,
      stdout,
    })),
  );

const unrunnable = (name: string, reason: string): NodeRuntimeError =>
  makeNodeRuntimeError("release_failed", `Could not run ${name}: ${reason}`);

/**
 * Runs one program to its end within `deadline`, keeping its first 64 KiB of
 * output. The program gets no shell and the environment in `command` alone.
 */
export const runProcess = (
  name: string,
  command: ChildProcess.Command,
  deadline: Duration.Input,
): Effect.Effect<ProcessResult, NodeRuntimeError, ChildProcessSpawner> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner;
    return yield* spawner.spawn(command).pipe(
      Effect.flatMap(collectRun),
      Effect.scoped,
      Effect.mapError((error) => unrunnable(name, error.message)),
      Effect.timeoutOrElse({
        duration: deadline,
        orElse: () =>
          Effect.fail(
            unrunnable(name, "it did not finish within its deadline."),
          ),
      }),
    );
  });

const PGREP = "/usr/bin/pgrep";
const PS = "/bin/ps";
const PROBE_DEADLINE = "30 seconds";

const probe = (name: string, program: string, arguments_: readonly string[]) =>
  runProcess(
    name,
    ChildProcess.make(program, arguments_, {
      env: {},
      extendEnv: false,
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
    }),
    PROBE_DEADLINE,
  ).pipe(
    Effect.flatMap(({ exitCode, stdout }) =>
      exitCode === 0 || exitCode === 1
        ? Effect.succeed(exitCode === 0 ? stdout : "")
        : Effect.fail(
            makeNodeRuntimeError(
              "release_failed",
              `the process list is unavailable (${name} exit ${String(exitCode)})`,
            ),
          ),
    ),
  );

/** `text` as an extended regular expression that matches it and nothing else. */
export const literally = (text: string): string =>
  text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

/**
 * The ids of the running processes whose command line matches `pattern`, an
 * extended regular expression. The release commands run without a Node, so
 * the Node's process manager does not exist there; the process list is the
 * evidence. A list `pgrep` cannot read proves nothing, so that fails.
 */
export const matchingProcesses = (pattern: string) =>
  probe("pgrep", PGREP, ["-f", "--", pattern]).pipe(
    Effect.map((stdout) => stdout.trim().split("\n").filter(Boolean)),
  );

/** The whole command line of a running process, or nothing once it has gone. */
export const commandLineOf = (id: string) =>
  probe("ps", PS, ["-ww", "-o", "args=", "-p", id]).pipe(
    Effect.map((stdout) => stdout.trim()),
  );
