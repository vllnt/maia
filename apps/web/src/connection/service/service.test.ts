import {
  createLocalNodeClient,
  MAIA_PROTOCOL_VERSION,
  type MaiaTransport,
} from "@maiaos/sdk";
import { Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import { readsOf } from "../../host";

import { makeReadGate, READS_AT_ONCE } from "./gate";
import { burstOf, FALLBACK, feedOf } from "./testing/feed-fixture";

/** A Node that answers each read after 20 ms, counting the reads it holds at once. */
const slowNode = () => {
  const seen = { inFlight: 0, most: 0, sent: 0 };
  const transport: MaiaTransport = {
    request: (envelope) =>
      Effect.runPromise(
        Effect.gen(function* () {
          seen.sent += 1;
          seen.inFlight += 1;
          seen.most = Math.max(seen.most, seen.inFlight);
          yield* Effect.sleep("20 millis");
          seen.inFlight -= 1;
          return {
            correlationId: envelope.messageId,
            kind: "response",
            messageId: "response_fake",
            payload: { ok: true, result: {} },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          };
        }),
      ),
  };
  return { seen, transport };
};

/** Waits until the Node saw `count` reads, on the real clock, for 5 s at most: a busy host runs the reads late. */
const sentReaches = (seen: { readonly sent: number }, count: number) =>
  Effect.sleep("10 millis").pipe(
    Effect.repeat({ times: 500, until: () => seen.sent >= count }),
    Effect.andThen(Effect.sync(() => seen.sent)),
    Effect.map((sent) => {
      expect(sent).toBe(count);
    }),
  );

describe("a burst of changes over many live reads", () => {
  it("never sends the Node more than READS_AT_ONCE reads at once, and each read once", async () => {
    const node = slowNode();
    const gate = makeReadGate(node.transport);
    const client = createLocalNodeClient(gate.transport);
    const readPage = (offset: number) =>
      Effect.ignore(
        Effect.tryPromise(() =>
          client.readSessionHistory(
            {
              limit: 50,
              offset,
              target: { kind: "session", sessionId: "session_one" },
            },
            { messageId: `request_${String(offset)}` },
          ),
        ),
      );
    await Effect.runPromise(
      Effect.gen(function* () {
        const { fake, feed } = yield* feedOf(gate.forget);
        const fibers = yield* Effect.forEach(
          Array.from({ length: 12 }, (_, offset) => offset),
          (offset) =>
            Effect.forkChild(
              readsOf(readPage(offset), { wake: feed.wakeOf({}, FALLBACK) }),
            ),
        );
        yield* sentReaches(node.seen, 12);
        yield* fake.push(burstOf(50));
        yield* sentReaches(node.seen, 24);
        // Each read once: nothing more comes once the burst settled.
        yield* Effect.sleep("1 second");
        expect(node.seen.sent).toBe(24);
        expect(node.seen.most).toBeLessThanOrEqual(READS_AT_ONCE);
        yield* Fiber.interruptAll(fibers);
      }),
    );
  });
});
