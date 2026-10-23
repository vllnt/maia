import { Writable } from "node:stream";

import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  DesktopParent,
  withDesktopParent,
} from "../runtime/desktop-parent/index.js";

import { exitAfterOutput } from "./exit.js";

/** A reader that is behind: each write completes when the test releases it. */
const heldOutput = () => {
  const pending: (() => void)[] = [];
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      pending.push(() => {
        callback();
      });
    },
  });
  output.write("queued");
  const release = (): void => {
    const done = pending.shift();
    if (done === undefined) return;
    done();
    release();
  };
  return { output, release };
};

/** Nothing queued: on macOS even an empty write fails once the reader closes. */
const idleOutput = () =>
  new Writable({
    write() {
      throw new Error("The exit path wrote to a stream with nothing queued.");
    },
  });

const exitPath = (
  command: Effect.Effect<number>,
  stdout: Writable = idleOutput(),
  stderr: Writable = idleOutput(),
) => {
  const exits: number[] = [];
  const run = exitAfterOutput(command, {
    exit(code) {
      exits.push(code);
    },
    stderr,
    stdout,
  });
  return { exits, run };
};

describe("maia-node exit path", () => {
  it.effect(
    "exits with a failed command's code once stdout and stderr drain",
    () =>
      Effect.gen(function* () {
        const stdout = heldOutput();
        const stderr = heldOutput();
        const { exits, run } = exitPath(
          Effect.succeed(64),
          stdout.output,
          stderr.output,
        );
        const fiber = yield* Effect.forkChild(run);
        yield* TestClock.adjust("1 second");
        expect(exits).toEqual([]);
        stdout.release();
        yield* TestClock.adjust("1 second");
        expect(exits).toEqual([]);
        stderr.release();
        yield* Fiber.join(fiber);
        expect(exits).toEqual([64]);
      }),
  );

  it.effect("leaves a drained exit 0 to the event loop", () =>
    Effect.gen(function* () {
      const { exits, run } = exitPath(Effect.succeed(0));
      yield* run;
      expect(exits).toEqual([]);
    }),
  );

  it.effect("exits 0 explicitly after an interrupted command", () =>
    Effect.gen(function* () {
      const { exits, run } = exitPath(Effect.interrupt);
      yield* Fiber.await(yield* Effect.forkChild(run));
      expect(exits).toEqual([0]);
    }),
  );

  it.effect("stops the command's own fibers before it exits", () =>
    Effect.gen(function* () {
      const events: string[] = [];
      const started = yield* Deferred.make<true>();
      const command = Effect.gen(function* () {
        const serving = yield* Effect.forkChild(
          Deferred.succeed(started, true).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                events.push("serving stopped");
              }),
            ),
          ),
        );
        return yield* Fiber.join(serving);
      });
      const fiber = yield* Effect.forkChild(
        exitAfterOutput(command, {
          exit(code) {
            events.push(`exit ${String(code)}`);
          },
          stderr: idleOutput(),
          stdout: idleOutput(),
        }),
      );
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
      expect(events).toEqual(["serving stopped", "exit 0"]);
    }),
  );

  it.effect(
    "keeps a returned code when interrupted while the command's fibers stop",
    () =>
      Effect.gen(function* () {
        const events: string[] = [];
        const started = yield* Deferred.make<true>();
        const stopping = yield* Deferred.make<true>();
        const stop = yield* Deferred.make<true>();
        const command = Effect.gen(function* () {
          yield* Effect.forkChild(
            Deferred.succeed(started, true).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Deferred.succeed(stopping, true).pipe(
                  Effect.andThen(Deferred.await(stop)),
                  Effect.andThen(
                    Effect.sync(() => {
                      events.push("serving stopped");
                    }),
                  ),
                ),
              ),
            ),
          );
          yield* Deferred.await(started);
          return 3;
        });
        const fiber = yield* Effect.forkChild(
          exitAfterOutput(command, {
            exit(code) {
              events.push(`exit ${String(code)}`);
            },
            stderr: idleOutput(),
            stdout: idleOutput(),
          }),
        );
        yield* Deferred.await(stopping);
        // Starting at once delivers the interrupt before the cleanup resumes.
        const interrupted = yield* Effect.forkChild(Fiber.interrupt(fiber), {
          startImmediately: true,
        });
        yield* Deferred.succeed(stop, true);
        yield* Fiber.join(interrupted);
        expect(events).toEqual(["serving stopped", "exit 3"]);
      }),
  );

  it.effect("keeps Effect's exit code for a defect", () =>
    Effect.gen(function* () {
      const { exits, run } = exitPath(Effect.die(new Error("defect")));
      yield* run;
      expect(exits).toEqual([1]);
    }),
  );

  it.effect.each([3, 0])(
    "exits with code %i once readers that never read pass the shared deadline",
    (code) =>
      Effect.gen(function* () {
        const { exits, run } = exitPath(
          Effect.succeed(code),
          heldOutput().output,
          heldOutput().output,
        );
        const fiber = yield* Effect.forkChild(run);
        yield* TestClock.adjust("4999 millis");
        expect(exits).toEqual([]);
        yield* TestClock.adjust("1 millis");
        yield* Fiber.join(fiber);
        expect(exits).toEqual([code]);
      }),
  );

  it.effect(
    "leaves by a closed Desktop pipe's deadline after a slow cleanup",
    () =>
      Effect.gen(function* () {
        const events: string[] = [];
        const closed = yield* Deferred.make<true>();
        const acquired = yield* Deferred.make<true>();
        const draining = yield* Deferred.make<true>();
        const release = yield* Deferred.make<true>();
        const node = Effect.acquireRelease(
          Deferred.succeed(acquired, true),
          () =>
            Deferred.succeed(draining, true).pipe(
              Effect.andThen(Deferred.await(release)),
            ),
        ).pipe(Effect.andThen(Effect.never), Effect.scoped);
        const command = withDesktopParent(node).pipe(
          Effect.provideService(DesktopParent, {
            closed: Deferred.await(closed).pipe(Effect.asVoid),
            forceExit: Effect.sync(() => {
              events.push("forced exit");
            }),
          }),
        );
        const stdout = heldOutput();
        const stderr = heldOutput();
        const fiber = yield* Effect.forkChild(
          exitAfterOutput(command, {
            exit(code) {
              events.push(`exit ${String(code)}`);
            },
            stderr: stderr.output,
            stdout: stdout.output,
          }),
        );
        yield* Deferred.await(acquired);
        yield* Deferred.succeed(closed, true);
        yield* Deferred.await(draining);
        yield* TestClock.adjust("9 seconds");
        yield* Deferred.succeed(release, true);
        yield* TestClock.adjust("999 millis");
        expect(events).toEqual([]);
        yield* TestClock.adjust("1 millis");
        const atDeadline = [...events];
        stdout.release();
        stderr.release();
        yield* Fiber.join(fiber);
        expect(atDeadline).toEqual(["exit 0"]);
      }),
  );

  it.effect.each([
    { ending: "fails", error: new Error("write EPIPE"), stream: "stdout" },
    { ending: "closes", error: undefined, stream: "stderr" },
  ] as const)(
    "keeps the command's code and waits for the other stream when $stream $ending",
    ({ error, stream }) =>
      Effect.gen(function* () {
        const outputs = { stderr: heldOutput(), stdout: heldOutput() };
        const { exits, run } = exitPath(
          Effect.succeed(3),
          outputs.stdout.output,
          outputs.stderr.output,
        );
        const fiber = yield* Effect.forkChild(run);
        yield* TestClock.adjust("1 second");
        outputs[stream].output.destroy(error);
        yield* TestClock.adjust("1 second");
        expect(exits).toEqual([]);
        outputs[stream === "stdout" ? "stderr" : "stdout"].release();
        yield* Fiber.join(fiber);
        expect(exits).toEqual([3]);
      }),
  );

  it.effect(
    "finishes the drain and keeps the code when interrupted during it",
    () =>
      Effect.gen(function* () {
        const stdout = heldOutput();
        const { exits, run } = exitPath(Effect.succeed(3), stdout.output);
        const fiber = yield* Effect.forkChild(run);
        yield* TestClock.adjust("1 second");
        const interrupted = yield* Effect.forkChild(Fiber.interrupt(fiber));
        yield* TestClock.adjust("1 second");
        expect(exits).toEqual([]);
        stdout.release();
        yield* Fiber.join(interrupted);
        expect(exits).toEqual([3]);
      }),
  );
});
