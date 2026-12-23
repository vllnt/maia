import { MaiaClientError } from "@maiaos/sdk";
import { Effect, Fiber, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { failedWith, fakePage, type Sent } from "../../testing/fake-page";
import { Connection, makeConnection } from "../service";

import { failureText, writeNode } from "./write";

const over = (answer: (sent: Sent) => Response) =>
  Layer.succeed(Connection, makeConnection(fakePage(answer).platform));

const UNUSED = () => Response.json({}, { status: 500 });

describe("a command to the Node", () => {
  it("gives the call a command ID and a request ID, new for each command", async () => {
    const run = Effect.provide(
      writeNode((_client, call) =>
        Promise.resolve([call.commandId, call.options.messageId]),
      ),
      over(UNUSED),
    );
    const [first, second] = await Promise.all([
      Effect.runPromise(run),
      Effect.runPromise(run),
    ]);
    expect(first?.every((id) => id.length > 0)).toBe(true);
    expect(first?.[0]).not.toBe(second?.[0]);
  });

  it("fails with the Node's own text when it refuses the command", async () => {
    const failure = await Effect.runPromise(
      writeNode((client, { commandId, options }) =>
        client.stopSession(
          { commandId, expectedRevision: "1", sessionId: "session_one" },
          options,
        ),
      ).pipe(
        Effect.flip,
        Effect.provide(
          over((sent) =>
            failedWith(sent, {
              code: "storage_conflict",
              message: "The Session revision is stale.",
            }),
          ),
        ),
      ),
    );
    // The code stays beside the words, so a page can say it plainer.
    expect(failure).toEqual({
      code: "storage_conflict",
      text: "The Session revision is stale.",
    });
  });

  it("fails with the page's words when the Node gave none", async () => {
    const failure = await Effect.runPromise(
      writeNode(() => Promise.reject(new Error("offline"))).pipe(
        Effect.flip,
        Effect.provide(over(UNUSED)),
      ),
    );
    expect(failure.text).toBe(
      "The Node did not answer, so the change may have been made. Read the current state again.",
    );
    // The Node never answered: the write may have landed, so no page calls it "not sent".
    expect(failure.unanswered).toBe(true);
  });
});

/** Lets the forked command reach its request: it waits on the scheduler, not on the test clock. */
const idle = TestClock.withLive(Effect.sleep("10 millis"));

/** A fetch the Node never answers: it took the request and went quiet. */
const silentFetch: typeof globalThis.fetch = () =>
  new Promise<Response>(() => {
    // No answer, ever.
  });

describe("a command the Node never answers", () => {
  it("fails as unanswered after 30 s with the may-have-been-made words, aborts the request and forgets the held reads", async () => {
    const signals: AbortSignal[] = [];
    const { platform } = fakePage(UNUSED);
    const program = Effect.gen(function* () {
      const forgets = yield* Ref.make(0);
      const connection = Layer.succeed(Connection, {
        ...makeConnection({ ...platform, fetch: silentFetch }),
        forgetReads: Ref.update(forgets, (count) => count + 1),
      });
      const fiber = yield* Effect.forkChild(
        writeNode((client, call) => {
          signals.push(call.options.signal);
          return client.stopSession(
            {
              commandId: call.commandId,
              expectedRevision: "1",
              sessionId: "session_one",
            },
            call.options,
          );
        }).pipe(Effect.flip, Effect.provide(connection)),
      );
      yield* idle;
      yield* TestClock.adjust("29 seconds");
      expect(fiber.pollUnsafe()).toBeUndefined();
      expect(yield* Ref.get(forgets)).toBe(0);
      yield* TestClock.adjust("1 second");
      const failure = yield* Fiber.join(fiber);
      return { failure, forgets: yield* Ref.get(forgets) };
    });
    const { failure, forgets } = await Effect.runPromise(
      program.pipe(Effect.provide(TestClock.layer())),
    );
    expect(failure).toEqual({
      text: "The Node did not answer, so the change may have been made. Read the current state again.",
      unanswered: true,
    });
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
    expect(forgets).toBe(1);
  });
});

describe("failureText", () => {
  it("prefers the Node's text", () => {
    expect(
      failureText(
        new MaiaClientError("remote_error", "x", {
          remoteError: {
            code: "storage_conflict",
            message: "The title is taken.",
            retryable: false,
          },
        }),
      ),
    ).toBe("The title is taken.");
  });

  it("words an error that carries no text of the Node", () => {
    expect(failureText(new MaiaClientError("cancelled", "stopped"))).toBe(
      "The request was cancelled.",
    );
  });
});
