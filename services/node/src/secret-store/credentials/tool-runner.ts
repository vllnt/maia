import { Data, Effect, Stream } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type {
  ManagedOrdinaryProcess,
  ManagedProcessExit,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
} from "../../runtime/process/resource/contract/index.js";

/**
 * Why a tool launch failed. `tool_unavailable` means the process manager
 * never started the tool, so the tool received nothing; any other problem
 * leaves the effect of the input unknown. No tool output ever travels with a
 * problem.
 */
export type ToolProblem =
  "host_failed" | "output_limit" | "timeout" | "tool_unavailable";

export class ToolFailure extends Data.TaggedError("ToolFailure")<{
  readonly problem: ToolProblem;
}> {}

/** What one launch answered: its exit code and its standard output. */
export type ToolReply = {
  readonly exitCode: number;
  readonly stdout: Buffer;
};

/** One launch: the argument list and the bytes written to standard input. */
export type ToolInvocation = {
  readonly arguments_: readonly string[];
  readonly input: Buffer;
};

export type ToolRun = (
  invocation: ToolInvocation,
) => Effect.Effect<ToolReply, ToolFailure>;

const DEADLINE_MILLISECONDS = 10_000;
const MAXIMUM_OUTPUT_BYTES = 16 * 1024;
const MAXIMUM_INPUT_BYTES = 8 * 1024;

const launchRequest = (
  executable: string,
  invocation: ToolInvocation,
  commandId: string,
): ProcessResourceLaunchRequest => ({
  arguments_: [...invocation.arguments_],
  environment: {},
  executable,
  limits: {
    maximumCpuTimeMilliseconds: DEADLINE_MILLISECONDS,
    maximumMemoryBytes: 256 * 1024 * 1024,
    maximumProcessCount: 4,
    maximumWallTimeMilliseconds: DEADLINE_MILLISECONDS,
  },
  owner: { commandId, kind: "secret-store" },
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: MAXIMUM_INPUT_BYTES,
    maximumPendingInputBytes: MAXIMUM_INPUT_BYTES,
    maximumPendingOutputBytes: 4 * MAXIMUM_OUTPUT_BYTES,
  },
  workingDirectory: "/",
});

const fail = (problem: ToolProblem): ToolFailure =>
  new ToolFailure({ problem });

const newCommandId = (crypto: SecureRandom.SecureRandom["Service"]) =>
  crypto.uuidV4().pipe(
    Effect.map((identity) => `secret_store_${identity}`),
    Effect.mapError(() => fail("tool_unavailable")),
  );

type Collected = { readonly stdout: Buffer[]; readonly totalBytes: number };

/**
 * A host that cannot buffer the output fails the stream as `saturated` before
 * the byte count in `collectOutput` sees it, so that failure is the same flood.
 */
const outputFailure = (error: NodeRuntimeError | ToolFailure): ToolFailure =>
  error instanceof ToolFailure
    ? error
    : fail(error.code === "saturated" ? "output_limit" : "host_failed");

/** Keeps stdout, drops stderr, and fails once both together pass the cap. */
const collectOutput = (
  process_: ManagedOrdinaryProcess,
): Effect.Effect<Buffer, ToolFailure> =>
  Stream.merge(
    process_.standardOutput.pipe(
      Stream.map((bytes) => ({ bytes, retain: true })),
    ),
    process_.standardError.pipe(
      Stream.map((bytes) => ({ bytes, retain: false })),
    ),
  ).pipe(
    Stream.runFoldEffect(
      (): Collected => ({ stdout: [], totalBytes: 0 }),
      (collected, { bytes, retain }) => {
        const totalBytes = collected.totalBytes + bytes.byteLength;
        if (totalBytes > MAXIMUM_OUTPUT_BYTES)
          return Effect.fail(fail("output_limit"));
        return Effect.succeed({
          stdout: retain
            ? [...collected.stdout, Buffer.from(bytes)]
            : collected.stdout,
          totalBytes,
        });
      },
    ),
    Effect.mapError(outputFailure),
    Effect.map(({ stdout }) => Buffer.concat(stdout)),
  );

const exitCodeOf = (exit: ManagedProcessExit): number | undefined =>
  exit.state === "exited" && exit.signal === null && exit.code !== null
    ? exit.code
    : undefined;

/**
 * Writes the input, closes stdin, then reads the answer and waits for a clean
 * exit. A tool that exits without reading stdin, as `--version` does, can
 * leave the host unable to deliver the close, so a failed close alone decides
 * nothing: the clean exit and cleanup below still have to hold.
 */
const settle = (
  process_: ManagedOrdinaryProcess,
  input: Buffer,
): Effect.Effect<ToolReply, ToolFailure> =>
  Effect.gen(function* () {
    const stdin = process_.standardInput;
    if (stdin === undefined) return yield* Effect.fail(fail("host_failed"));
    if (input.byteLength > 0) yield* stdin.write(input);
    yield* Effect.ignore(stdin.close);
    const stdout = yield* collectOutput(process_);
    const exit = yield* process_.exit;
    const cleanup = yield* process_.terminate;
    const exitCode = exitCodeOf(exit);
    if (exitCode === undefined || cleanup.state !== "clean")
      return yield* Effect.fail(fail("host_failed"));
    return { exitCode, stdout };
  }).pipe(
    Effect.mapError((error) =>
      error instanceof ToolFailure ? error : fail("host_failed"),
    ),
  );

const runScoped = (
  manager: ProcessResourceManagerService,
  crypto: SecureRandom.SecureRandom["Service"],
  launch: { readonly executable: string; readonly invocation: ToolInvocation },
): Effect.Effect<ToolReply, ToolFailure> =>
  Effect.scoped(
    Effect.gen(function* () {
      const commandId = yield* newCommandId(crypto);
      const process_ = yield* manager
        .spawn(launchRequest(launch.executable, launch.invocation, commandId))
        .pipe(Effect.mapError(() => fail("tool_unavailable")));
      if (process_.control !== "process")
        return yield* Effect.fail(fail("tool_unavailable"));
      yield* Effect.addFinalizer(() => Effect.ignore(process_.terminate));
      return yield* settle(process_, launch.invocation.input);
    }),
  );

/**
 * Runs one admitted secret-store tool through the Node's process manager: a
 * fixed argument list and an empty environment, no shell, the input written
 * to stdin and then closed, a deadline, and bounded output. Neither stdout
 * nor stderr reaches an error. The scope ends the tool's process tree when
 * the call finishes, fails or gets cancelled. The caller supplies the random
 * source that names each launch.
 */
export const makeToolRunner = (
  manager: ProcessResourceManagerService,
  executable: string,
): Effect.Effect<ToolRun, never, SecureRandom.SecureRandom> =>
  SecureRandom.SecureRandom.pipe(
    Effect.map(
      (crypto): ToolRun =>
        (invocation) =>
          runScoped(manager, crypto, { executable, invocation }).pipe(
            Effect.timeoutOrElse({
              duration: DEADLINE_MILLISECONDS,
              orElse: () => Effect.fail(fail("timeout")),
            }),
          ),
    ),
  );
