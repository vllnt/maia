import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Fiber, Logger } from "effect";

import { VoiceInputCaptureError } from "./capture.ts";
import { observeVoiceStartup } from "./startup-health.ts";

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
