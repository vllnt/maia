import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import { Cause, Deferred, Effect, Exit, Fiber, Logger } from "effect";

import {
  forkEffect,
  interruptFiber,
  launchEffect,
  makeEffectOwner,
  reportDefects,
  runEffectPromise,
  runEffectSync,
} from "./runtime.ts";

const sourceRoot = new URL("../../", import.meta.url);

/** Every production source file of the client, by path relative to `src/`; tests and testing support excluded. */
const productionSources = Effect.tryPromise(async () => {
  const entries = await readdir(sourceRoot, { recursive: true });
  const files = entries.filter(
    (file) =>
      /\.tsx?$/u.test(file) &&
      !/\.test\.tsx?$/u.test(file) &&
      !/(?:^|\/)testing\//u.test(file),
  );
  return Promise.all(
    files.map(
      async (file) =>
        [file, await readFile(new URL(file, sourceRoot), "utf8")] as const,
    ),
  );
});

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
  const exit = exits[0];
  assert.ok(exit !== undefined && Exit.isFailure(exit));
  assert.strictEqual(Cause.squash(exit.cause), failure);
  await assert.rejects(runEffectPromise(Effect.fail(failure)), (error) => {
    assert.strictEqual(error, failure);
    return true;
  });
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

void test("an unobserved defect is logged and a throwing exit handler cannot escape", async () => {
  const logged: { readonly cause: unknown; readonly message: unknown }[] = [];
  const logger = Logger.layer([
    Logger.make(({ cause, message }) => {
      logged.push({ cause: Cause.squash(cause), message });
    }),
  ]);
  const defect = new Error("defect");
  const exit = Effect.runSync(
    reportDefects(Effect.die(defect)).pipe(Effect.exit, Effect.provide(logger)),
  );
  assert.ok(Exit.isFailure(exit));
  assert.strictEqual(Cause.squash(exit.cause), defect);
  assert.deepEqual(logged, [
    { cause: defect, message: ["A client program died."] },
  ]);
  Effect.runSync(
    reportDefects(Effect.fail("expected")).pipe(
      Effect.exit,
      Effect.provide(logger),
    ),
  );
  assert.equal(logged.length, 1);

  const finished = runEffectSync(Deferred.make<boolean>());
  assert.doesNotThrow(() => {
    launchEffect(Effect.void, {
      onExit: () => {
        throw new Error("exit handler");
      },
    });
  });
  launchEffect(Effect.void, {
    onExit: () => {
      runEffectSync(Deferred.succeed(finished, true));
    },
  });
  assert.equal(await runEffectPromise(Deferred.await(finished)), true);
});

void test("only the runtime bridge starts Effect programs in the client", async () => {
  const sources = await runEffectPromise(productionSources);
  const starters = sources.flatMap(([file, source]) =>
    file.startsWith("platform/runtime/") ||
    !/Effect\.run[A-Z]|ManagedRuntime|\.run(?:Fork|Sync|Promise|Callback)\(/u.test(
      source,
    )
      ? []
      : [file],
  );
  assert.ok(sources.length > 100, `read ${String(sources.length)} files`);
  assert.deepEqual(starters, []);
});
