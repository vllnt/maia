import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Logger } from "effect";
import { TestClock } from "effect/testing";

import {
  advanceVoiceHealth,
  formatVoiceHealth,
  makeVoiceHealth,
} from "./health.ts";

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
