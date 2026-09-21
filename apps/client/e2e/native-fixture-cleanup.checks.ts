import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";

import { Effect, Exit } from "effect";

import { releaseChild, settleChild } from "./native-fixture-cleanup.ts";

const childResource = Effect.acquireRelease(
  Effect.sync(() =>
    spawn(process.execPath, ["-e", "process.stdin.resume()"], {
      stdio: ["pipe", "pipe", "ignore"],
    }),
  ),
  releaseChild,
);

void test("cleanup terminates an inert child and removes its listeners", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const child = yield* childResource;
        yield* settleChild(child);
        assert.ok(child.exitCode !== null || child.signalCode !== null);
        assert.equal(child.listenerCount("exit"), 0);
        assert.equal(child.listenerCount("error"), 0);
        assert.equal(child.stdin.listenerCount("error"), 0);
      }),
    ),
  ));

void test("already-exited cleanup neither signals nor subscribes", (context) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const child = yield* childResource;
        yield* settleChild(child);
        const kill = context.mock.method(child, "kill");
        yield* settleChild(child);
        assert.equal(kill.mock.callCount(), 0);
        assert.equal(child.listenerCount("exit"), 0);
      }),
    ),
  ));

void test("stdin failure is reported after termination, not swallowed", (context) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const child = yield* childResource;
        context.mock.method(child.stdin, "end", () => {
          throw new Error("injected stdin cleanup failure");
        });
        const result = yield* Effect.exit(settleChild(child));
        assert.ok(Exit.isFailure(result));
        assert.match(String(result.cause), /injected stdin cleanup failure/u);
        assert.ok(child.exitCode !== null || child.signalCode !== null);
        assert.equal(child.listenerCount("exit"), 0);
        assert.equal(child.stdin.listenerCount("error"), 0);
      }),
    ),
  ));

void test("scoped finalizer exposes cleanup failure as a defect", (context) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const result = yield* Effect.exit(
        Effect.scoped(
          Effect.gen(function* () {
            const child = yield* childResource;
            context.mock.method(child.stdin, "end", () => {
              throw new Error("injected finalizer failure");
            });
          }),
        ),
      );
      assert.ok(Exit.isFailure(result));
      assert.match(String(result.cause), /injected finalizer failure/u);
    }),
  ));
