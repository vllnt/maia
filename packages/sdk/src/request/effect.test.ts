import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";
import { Clock, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import {
  type MaiaEffectTransport,
  makeLocalNodeEffectRequester,
} from "./effect.js";
import type { LocalNodeRequestOptions } from "./options.js";

const payload = { method: "node.status", parameters: {} } as const;
const anyOutput = { parse: (value: unknown) => value };

type SentRequest = {
  readonly envelope: ProtocolRequestEnvelope<unknown>;
  readonly signal?: AbortSignal;
};

/** An Effect transport that answers after ten seconds of its Effect clock. */
const slowTransport = () => {
  const sent: SentRequest[] = [];
  const transport: MaiaEffectTransport = {
    request: (envelope, options) =>
      Effect.sleep("10 seconds").pipe(
        Effect.tap(() =>
          Effect.sync(() => sent.push({ envelope, ...options })),
        ),
        Effect.as({
          correlationId: envelope.messageId,
          kind: "response",
          messageId: "response_slow",
          payload: { ok: true, result: { ready: true } },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      ),
  };
  return { sent, transport };
};

void test("the SDK's own requester ignores deadlineAt", async () => {
  const { sent, transport } = slowTransport();
  const request = makeLocalNodeEffectRequester(transport);
  const run = (options: LocalNodeRequestOptions) =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        request(payload, anyOutput, options),
      );
      yield* TestClock.adjust("10 seconds");
      return yield* Fiber.join(fiber);
    });

  const elapsed = await Effect.runPromise(
    Effect.gen(function* () {
      const plain = yield* run({ messageId: "request_deadline" });
      const startedAt = yield* Clock.monotonicTimeNanos;
      // The request outlives this instant by five seconds.
      const bounded = yield* run({
        deadlineAt: startedAt + 5_000_000_000n,
        messageId: "request_deadline",
      });
      assert.deepEqual(bounded, plain);
      return (yield* Clock.monotonicTimeNanos) - startedAt;
    }).pipe(Effect.provide(TestClock.layer())),
  );

  assert.equal(elapsed, 10_000_000_000n);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], sent[0]);
});
