import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Fiber, Logger } from "effect";
import { TestClock } from "effect/testing";

import {
  advanceVoiceHealth,
  formatVoiceHealth,
  makeVoiceHealth,
} from "./voice-health.ts";
import { VoiceInputCaptureError } from "./voice-input-capture.ts";
import { observeVoiceStartup } from "./voice-startup-health.ts";

void test("health coalesces floods, caps records and counts, and fences revoked owners", () => {
  const logs: unknown[] = [];
  return Effect.runPromise(
    Effect.gen(function* () {
      const health = yield* makeVoiceHealth();
      const replacement = yield* makeVoiceHealth();
      health.record({
        capture: true,
        playback: true,
        status: "connected",
        type: "state",
      });
      assert.equal(health.snapshot().capture, true);
      assert.equal(health.snapshot().playback, true);
      assert.equal(health.snapshot().audioSent, "unavailable");
      assert.equal(health.snapshot().audible, "unknown");
      Array.from({ length: 10_000 }).forEach(() => {
        health.record({ type: "audio" });
      });
      assert.equal(logs.length, 0);
      yield* TestClock.adjust("1 second");
      assert.equal(logs.length, 1);
      assert.equal(health.snapshot().audioEvents, 10_000);
      yield* Effect.forEach(Array.from({ length: 130 }), () =>
        Effect.sync(() => {
          health.record({ type: "transcription" });
        }).pipe(Effect.andThen(TestClock.adjust("1 second"))),
      );
      assert.equal(logs.length, 120);
      const saturated = advanceVoiceHealth(
        { ...health.snapshot(), audioEvents: 999_999 },
        { type: "audio" },
      );
      assert.equal(saturated.audioEvents, 999_999);
      assert.ok(formatVoiceHealth(saturated).length < 512);
      health.revoke();
      const revoked = health.snapshot();
      health.record({ type: "failure" });
      assert.equal(health.snapshot(), revoked);
      assert.equal(replacement.snapshot().status, "disconnected");
      yield* TestClock.adjust("1 second");
      assert.equal(logs.length, 121);
      assert.ok(JSON.stringify(logs.at(-1)).includes("revoked=true"));
      yield* TestClock.adjust("1 hour");
      assert.equal(logs.length, 121);
    }).pipe(
      Effect.scoped,
      Effect.tap(() =>
        Effect.sync(() => {
          assert.equal(logs.length, 122);
          assert.ok(JSON.stringify(logs).includes("revoked=true"));
        }),
      ),
      Effect.provide(TestClock.layer()),
      Effect.provide(
        Logger.layer([
          Logger.make((entry) => {
            logs.push(entry.message);
          }),
        ]),
      ),
    ),
  );
});

void test("startup logs fixed phases, not successful values, failure causes or cancellation content", () => {
  const logs: unknown[] = [];
  return Effect.runPromise(
    Effect.gen(function* () {
      assert.equal(
        yield* observeVoiceStartup("token", Effect.succeed("SECRET_TOKEN")),
        "SECRET_TOKEN",
      );
      yield* Effect.exit(
        observeVoiceStartup("capture", Effect.fail(new Error("SECRET_DENIAL"))),
      );
      yield* Effect.exit(
        observeVoiceStartup(
          "capture",
          Effect.fail(new VoiceInputCaptureError("denied")),
        ),
      );
      const fiber = yield* Effect.forkChild(
        observeVoiceStartup("node-context", Effect.never),
      );
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(fiber);
      const output = JSON.stringify(logs);
      assert.ok(!output.includes("SECRET"));
      assert.ok(output.includes("state=ready"));
      assert.ok(output.includes("state=failed"));
      assert.ok(output.includes("state=cancelled"));
      assert.ok(output.includes("code=denied"));
      assert.equal(logs.length, 8);
    }).pipe(
      Effect.provide(
        Logger.layer([
          Logger.make((entry) => {
            logs.push(entry.message);
          }),
        ]),
      ),
    ),
  );
});
