import { IncomingMessage } from "node:http";
import { Socket } from "node:net";

import { MAX_NODE_API_BODY_BYTES } from "@maiaos/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { readNodeApiHttpBody } from "./body.js";

const makeRequest = () => new IncomingMessage(new Socket());

const run = <TValue, TError>(program: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestClock.layer())));

const expectDetached = (request: IncomingMessage) => {
  expect(request.listenerCount("aborted")).toBe(0);
  expect(request.listenerCount("data")).toBe(0);
  expect(request.listenerCount("end")).toBe(0);
  expect(request.listenerCount("error")).toBe(0);
};

describe("reading one Node API request body", () => {
  it("joins the chunks of a body and detaches from the request", async () => {
    const request = makeRequest();
    const reading = run(readNodeApiHttpBody(request));
    request.emit("data", Buffer.from("ab"));
    request.emit("data", Buffer.from("cd"));
    request.emit("end");
    const body = await reading;
    expect(body.toString("utf8")).toBe("abcd");
    expectDetached(request);
  });

  it("refuses a body past the Node API limit and stops reading", async () => {
    const request = makeRequest();
    const reading = run(Effect.flip(readNodeApiHttpBody(request)));
    request.emit("data", Buffer.alloc(MAX_NODE_API_BODY_BYTES + 1));
    expect(await reading).toMatchObject({ code: "frame_too_large" });
    expect(request.isPaused()).toBe(true);
    expectDetached(request);
  });

  it("fails an aborted request as a retryable transport failure", async () => {
    const request = makeRequest();
    const reading = run(Effect.flip(readNodeApiHttpBody(request)));
    request.emit("aborted");
    expect(await reading).toMatchObject({
      code: "transport_failed",
      retryable: true,
    });
    expectDetached(request);
  });

  it("fails a request that errors while it reads", async () => {
    const request = makeRequest();
    const reading = run(Effect.flip(readNodeApiHttpBody(request)));
    request.emit("error", new Error("private_read_error"));
    expect(await reading).toMatchObject({ code: "transport_failed" });
    expectDetached(request);
  });

  it("fails a body that never ends at the request deadline", () => {
    const request = makeRequest();
    return run(
      Effect.gen(function* () {
        const settled = yield* Deferred.make<true>();
        const reading = yield* Effect.flip(readNodeApiHttpBody(request)).pipe(
          Effect.onExit(() => Deferred.succeed(settled, true)),
          Effect.forkChild,
        );
        yield* TestClock.adjust("4999 millis");
        expect(yield* Deferred.isDone(settled)).toBe(false);
        yield* TestClock.adjust("1 millis");
        expect(yield* Fiber.join(reading)).toMatchObject({
          code: "deadline_exceeded",
          retryable: true,
        });
        expectDetached(request);
      }),
    );
  });
});
