import { IncomingMessage } from "node:http";
import { Socket } from "node:net";

import { Effect, Metric } from "effect";
import { describe, expect, it, vi } from "vitest";

import { makeNodeApiPipelineRejectionHandler } from "./node-api-pipeline.js";

const acquireSocket = Effect.acquireRelease(
  Effect.sync(() => new Socket()),
  (socket) =>
    Effect.sync(() => {
      socket.destroy();
    }),
);

const resumeSocket = (socket: Socket) =>
  Effect.callback<true>((resume) => {
    const resumed = (): void => {
      resume(Effect.succeed(true));
    };
    socket.once("resume", resumed);
    socket.resume();
    return Effect.sync(() => {
      socket.off("resume", resumed);
    });
  });

const closeSocket = (socket: Socket) =>
  Effect.callback<true>((resume) => {
    const closed = (): void => {
      resume(Effect.succeed(true));
    };
    socket.once("close", closed);
    socket.destroy();
    return Effect.sync(() => {
      socket.off("close", closed);
    });
  });

describe("Node API pipeline rejection adapter", () => {
  it("keeps one resume guard per socket and removes only its own listener on close", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const rejected = yield* makeNodeApiPipelineRejectionHandler;
        const socket = yield* acquireSocket;
        const request = yield* Effect.sync(() => new IncomingMessage(socket));
        const unrelated = vi.fn();
        yield* Effect.sync(() => {
          socket.on("resume", unrelated);
          Array.from({ length: 32 }).forEach(() => {
            rejected(request, socket);
          });
        });
        expect(socket.isPaused()).toBe(true);
        expect(socket.listenerCount("resume")).toBe(2);
        yield* resumeSocket(socket);
        expect(socket.isPaused()).toBe(true);
        expect(socket.destroyed).toBe(false);
        yield* resumeSocket(socket);
        expect(socket.isPaused()).toBe(true);
        expect(socket.listenerCount("resume")).toBe(2);
        yield* closeSocket(socket);
        expect(socket.listeners("resume")).toEqual([unrelated]);
        expect(socket.listenerCount("close")).toBe(0);
        const count = (yield* Metric.snapshot).find(
          ({ id }) => id === "maia_node_http_pipeline_rejections_total",
        );
        if (count?.type !== "Counter")
          throw new Error("Missing pipeline rejection metric.");
        expect(count.state.count).toBe(32);
      }).pipe(
        Effect.scoped,
        Effect.provideService(Metric.MetricRegistry, new Map()),
      ),
    ));

  it("does not pause a different socket or retain the guard when the owner closes", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const rejected = yield* makeNodeApiPipelineRejectionHandler;
        const first = yield* acquireSocket;
        const second = yield* acquireSocket;
        yield* Effect.sync(() => {
          rejected(new IncomingMessage(first), first);
        });
        yield* resumeSocket(second);
        expect(second.isPaused()).toBe(false);
        expect(second.listenerCount("resume")).toBe(0);
        expect(first.isPaused()).toBe(true);
        yield* closeSocket(first);
        expect(first.listenerCount("resume")).toBe(0);
        yield* Effect.sync(() => {
          rejected(new IncomingMessage(second), second);
        });
        expect(second.isPaused()).toBe(true);
        yield* closeSocket(second);
        expect(second.listenerCount("resume")).toBe(0);
      }).pipe(Effect.scoped),
    ));
});
