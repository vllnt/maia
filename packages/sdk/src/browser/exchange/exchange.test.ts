import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { exchange } from "./exchange.js";

void test("an exchange gives a request 30 seconds, then fails it as an unknown outcome and aborts the fetch", async () => {
  let aborted = false;
  const fetch: typeof globalThis.fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
        reject(new Error("aborted"));
      });
    });
  const envelope = {
    kind: "request",
    messageId: "request_drift",
    payload: { method: "goal.show", parameters: {} },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  } as const;
  const error = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Effect.flip(
          exchange({ fetch, origin: "http://127.0.0.1:41000" }, envelope),
        ),
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust("29 seconds");
      assert.equal(fiber.pollUnsafe(), undefined);
      yield* TestClock.adjust("2 seconds");
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  assert.equal(error.code, "outcome_unknown");
  assert.equal(aborted, true);
});
