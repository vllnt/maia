import { Effect, Stream } from "effect";
import { describe, expect, it } from "vitest";

import type {
  ManagedProcess,
  ProcessResourceLaunchRequest,
} from "../contract/index.js";

import { makeTestProcessResourceManager } from "./testing.js";

const launch = (source: string): ProcessResourceLaunchRequest => ({
  arguments_: ["--eval", source],
  environment: {},
  executable: process.execPath,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 60_000,
  },
  owner: { commandId: "command_01", kind: "codex-probe" },
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: process.cwd(),
});

const readText = (stream: ManagedProcess["standardOutput"]) =>
  Stream.runCollect(stream).pipe(
    Effect.map((chunks) =>
      Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8"),
    ),
  );

describe("test process resource manager output", () => {
  /**
   * Node queues its post-exit stdio flush with `process.nextTick` right after
   * it emits `exit`. Effect resumes the awaiting fiber through `setImmediate`,
   * so the exit wait plus one yield is a later event-loop turn than that
   * flush. The test waits on no timer.
   */
  it("keeps the output of a child that exited before anyone read it", async () => {
    const { manager } = makeTestProcessResourceManager();
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const process_ = yield* manager.spawn(
            launch(
              'process.stdout.write("kept-out"); process.stderr.write("kept-err")',
            ),
          );
          const exit = yield* process_.exit;
          yield* Effect.yieldNow;
          return {
            exit,
            stderr: yield* readText(process_.standardError),
            stdout: yield* readText(process_.standardOutput),
          };
        }),
      ),
    );
    expect(result).toMatchObject({
      exit: { code: 0, state: "exited" },
      stderr: "kept-err",
      stdout: "kept-out",
    });
  });

  it("streams output larger than the pipe buffer past the retaining listener", async () => {
    const bytes = 300_000;
    const { manager } = makeTestProcessResourceManager();
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const process_ = yield* manager.spawn(
            launch(`process.stdout.write("x".repeat(${String(bytes)}))`),
          );
          const stdout = yield* readText(process_.standardOutput);
          return { exit: yield* process_.exit, length: stdout.length };
        }),
      ),
    );
    expect(result).toMatchObject({
      exit: { code: 0, state: "exited" },
      length: bytes,
    });
  });
});

describe("test process resource manager input", () => {
  /**
   * The child closes its end of the input pipe and stays alive, as a worker
   * the Node is stopping does between its last read and its exit. Node
   * reports the broken pipe both to the write callback and as an `error`
   * event on the stream; with no listener the event is an uncaught
   * exception, which Vitest reports as an unhandled error and fails the run.
   */
  it("fails a write to a closed input pipe without an uncaught error", async () => {
    const { manager } = makeTestProcessResourceManager();
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const process_ = yield* manager.spawn({
            ...launch(
              'require("node:fs").closeSync(0); process.stdout.write("closed"); setTimeout(() => undefined, 60_000)',
            ),
            standardInput: "pipe",
          });
          yield* Stream.runHead(process_.standardOutput);
          const input = process_.standardInput;
          if (input === undefined) return "no-input";
          const written = yield* Effect.result(
            input.write(Buffer.from("after the reader left\n")),
          );
          yield* process_.terminate;
          return written._tag === "Failure" ? written.failure.code : "written";
        }),
      ),
    );
    expect(result).toBe("transport_failed");
  });
});
