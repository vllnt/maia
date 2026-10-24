import assert from "node:assert/strict";
import test from "node:test";

import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";

import { exitAfterOutput } from "./exit.js";

type Output = Parameters<typeof exitAfterOutput>[1]["stdout"];

/** A stream with nothing queued that records what it takes. */
const idle = (written: string[] = []): Output => ({
  on: constVoid,
  writableLength: 0,
  write: (chunk) => {
    written.push(chunk);
  },
});

/** Runs the program through exitAfterOutput and records its exit among the events. */
const exitOf = (program: Effect.Effect<number>, events: string[] = []) =>
  Effect.gen(function* () {
    const stderr: string[] = [];
    yield* exitAfterOutput(program, {
      exit: (code) => events.push(`exit ${String(code)}`),
      stderr: idle(stderr),
      stdout: idle(),
    });
    return { events, stderr: stderr.join("") };
  });

void test("exits once the queued output reaches its reader", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const flush = yield* Deferred.make<() => void>();
      const exited = yield* Deferred.make<number>();
      const stdout: Output = {
        ...idle(),
        writableLength: 1,
        write: (_chunk, done = constVoid) => {
          Deferred.doneUnsafe(flush, Effect.succeed(done));
        },
      };
      yield* Effect.forkChild(
        exitAfterOutput(Effect.succeed(0), {
          exit: (code) => Deferred.doneUnsafe(exited, Effect.succeed(code)),
          stderr: idle(),
          stdout,
        }),
      );
      const release = yield* Effect.raceFirst(
        Deferred.await(flush),
        Deferred.await(exited).pipe(Effect.as(constVoid)),
      );
      assert.equal(Deferred.isDoneUnsafe(exited), false);
      release();
      assert.equal(yield* Deferred.await(exited), 0);
    }),
  );
});

void test("stops the fibers the program forked before it exits", async () => {
  const events: string[] = [];
  const forked = Effect.never.pipe(
    Effect.onInterrupt(() => Effect.sync(() => events.push("fork stopped"))),
  );
  const program = Effect.forkChild(forked, { startImmediately: true });
  assert.deepEqual(
    await Effect.runPromise(exitOf(program.pipe(Effect.as(0)), events)),
    { events: ["fork stopped", "exit 0"], stderr: "" },
  );
});

void test("exits 130 without output when the program is interrupted", async () => {
  assert.deepEqual(await Effect.runPromise(exitOf(Effect.interrupt)), {
    events: ["exit 130"],
    stderr: "",
  });
});

void test("prints an unexpected failure's cause and exits 1", async () => {
  const { events, stderr } = await Effect.runPromise(
    exitOf(Effect.die(new Error("boom"))),
  );
  assert.deepEqual(events, ["exit 1"]);
  assert.match(stderr, /Error: boom/);
});
