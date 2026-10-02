import assert from "node:assert/strict";
import test from "node:test";

import { Deferred, Effect, Exit, Fiber } from "effect";

import {
  forkEffect,
  interruptFiber,
  launchEffect,
  makeEffectOwner,
  runEffectPromise,
  runEffectSync,
} from "./runtime.ts";

void test("a launched program reports its exit and its canceller runs its finalizers", async () => {
  const exits: string[] = [];
  launchEffect(Effect.succeed(1), {
    onExit: (exit) => {
      exits.push(Exit.isSuccess(exit) ? `success:${String(exit.value)}` : "");
    },
  });
  assert.deepEqual(exits, ["success:1"]);

  const started = runEffectSync(Deferred.make<boolean>());
  const released = runEffectSync(Deferred.make<boolean>());
  const interrupted = runEffectSync(Deferred.make<boolean>());
  const cancel = launchEffect(
    Deferred.succeed(started, true).pipe(
      Effect.andThen(Effect.never),
      Effect.ensuring(Deferred.succeed(released, true)),
    ),
    {
      onExit: (exit) => {
        runEffectSync(Deferred.succeed(interrupted, Exit.hasInterrupts(exit)));
      },
    },
  );
  await runEffectPromise(Deferred.await(started));
  cancel();
  assert.equal(await runEffectPromise(Deferred.await(released)), true);
  assert.equal(await runEffectPromise(Deferred.await(interrupted)), true);
});

void test("an aborted signal interrupts a launched program", async () => {
  const controller = new AbortController();
  const exited = runEffectSync(Deferred.make<boolean>());
  launchEffect(Effect.never, {
    onExit: (exit) => {
      runEffectSync(Deferred.succeed(exited, Exit.hasInterrupts(exit)));
    },
    signal: controller.signal,
  });
  controller.abort();
  assert.equal(await runEffectPromise(Deferred.await(exited)), true);
});

void test("failures reach onExit and the Promise boundary unchanged", async () => {
  const failure = new Error("expected");
  const exits: Exit.Exit<never, Error>[] = [];
  launchEffect(Effect.fail(failure), {
    onExit: (exit) => {
      exits.push(exit);
    },
  });
  assert.equal(exits.length, 1);
  assert.ok(exits[0] !== undefined && Exit.isFailure(exits[0]));
  await assert.rejects(runEffectPromise(Effect.fail(failure)), failure);
  assert.equal(runEffectSync(Effect.succeed("now")), "now");
});

void test("an owner interrupts every program it still runs when disposed", async () => {
  const owner = makeEffectOwner();
  const released = runEffectSync(Deferred.make<number>());
  const counted = { finished: 0, released: 0 };
  [1, 2].forEach(() => {
    owner.run(
      Effect.never.pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            counted.released += 1;
            return counted.released === 2
              ? Deferred.succeed(released, counted.released)
              : Effect.void;
          }),
        ),
      ),
    );
  });
  owner.run(
    Effect.sync(() => {
      counted.finished += 1;
    }),
  );
  assert.equal(counted.finished, 1);
  owner.dispose();
  assert.equal(await runEffectPromise(Deferred.await(released)), 2);
  owner.run(
    Effect.sync(() => {
      counted.finished += 1;
    }),
  );
  assert.equal(counted.finished, 1);
});

void test("an interrupted fiber ends interrupted", async () => {
  const fiber = forkEffect(Effect.never);
  interruptFiber(fiber);
  const exit = await runEffectPromise(Fiber.await(fiber));
  assert.equal(Exit.hasInterrupts(exit), true);
});
