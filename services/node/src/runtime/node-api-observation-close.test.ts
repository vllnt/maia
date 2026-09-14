import { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import { NODE_API_OBSERVATION_QUEUE_BYTES } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import { closeNodeApiObservationSocket } from "./node-api-observation-close.js";

const socketFixture = (
  bufferedAmount: number,
  readyState: NodeWS.WebSocket["readyState"] = NodeWS.WebSocket.OPEN,
) => ({
  bufferedAmount,
  readyState,
  terminate: vi.fn<() => void>(),
});
const runTest = (test: () => void) => Effect.runPromise(Effect.sync(test));

describe("native observation close byte admission", () => {
  it.each([
    { bytes: 0, code: undefined, reason: undefined },
    { bytes: 0, code: undefined, reason: "ignored without a close code" },
    { bytes: 2, code: 1000, reason: undefined },
    { bytes: 6, code: 1000, reason: "éé" },
    { bytes: 125, code: 1000, reason: "é".repeat(61) + "a" },
    { bytes: 125, code: 1000, reason: Buffer.alloc(123) },
  ])("admits exact native byte boundary %#", ({ bytes, code, reason }) =>
    runTest(() => {
      const socket = socketFixture(
        NODE_API_OBSERVATION_QUEUE_BYTES - bytes - 10,
      );
      const close = vi.fn<() => void>();
      expect(
        closeNodeApiObservationSocket(socket, { close, code, reason }),
      ).toEqual({
        bufferedBytes: socket.bufferedAmount,
        frameBytes: bytes,
        outcome: "admitted",
      });
      expect(close).toHaveBeenCalledOnce();
      expect(socket.terminate).not.toHaveBeenCalled();
    }),
  );

  it.each([
    {
      buffered: NODE_API_OBSERVATION_QUEUE_BYTES - 134,
      outcome: "saturated",
      reason: Buffer.alloc(123),
    },
    {
      buffered: NODE_API_OBSERVATION_QUEUE_BYTES,
      outcome: "saturated",
      reason: "",
    },
    { buffered: 0, outcome: "frame_too_large", reason: "é".repeat(62) },
    { buffered: 0, outcome: "frame_too_large", reason: Buffer.alloc(124) },
    { buffered: Number.NaN, outcome: "transport_failed", reason: "" },
    {
      buffered: Number.POSITIVE_INFINITY,
      outcome: "transport_failed",
      reason: "",
    },
    { buffered: -1, outcome: "transport_failed", reason: "" },
    { buffered: 0.5, outcome: "transport_failed", reason: "" },
    { buffered: undefined, outcome: "transport_failed", reason: "" },
  ])(
    "terminates unsafe native admission %# without enqueue",
    ({ buffered, outcome, reason }) =>
      runTest(() => {
        const socket = socketFixture(0);
        Object.defineProperty(socket, "bufferedAmount", { value: buffered });
        const close = vi.fn<() => void>();
        expect(
          closeNodeApiObservationSocket(socket, { close, code: 1000, reason })
            .outcome,
        ).toBe(outcome);
        expect(close).not.toHaveBeenCalled();
        expect(socket.terminate).toHaveBeenCalledOnce();
      }),
  );

  it.each([
    NodeWS.WebSocket.CONNECTING,
    NodeWS.WebSocket.CLOSING,
    NodeWS.WebSocket.CLOSED,
  ])(
    "preserves native state %s without imposing a second frame budget",
    (readyState) =>
      runTest(() => {
        const socket = socketFixture(0, readyState);
        Object.defineProperty(socket, "bufferedAmount", {
          get: () => {
            throw new Error(
              "Unexpected accounting read without a new close frame.",
            );
          },
        });
        const close = vi.fn<() => void>();
        expect(closeNodeApiObservationSocket(socket, { close })).toEqual({
          outcome: "continued",
        });
        expect(close).toHaveBeenCalledOnce();
        expect(socket.terminate).not.toHaveBeenCalled();
      }),
  );

  it.each(["accounting", "native"] as const)(
    "contains %s exceptions without exposing reason or error data",
    (failure) =>
      runTest(() => {
        const socket = socketFixture(0);
        const close = vi.fn(() => {
          if (failure === "native") throw new Error("private_native_error");
        });
        if (failure === "accounting")
          Object.defineProperty(socket, "bufferedAmount", {
            get: () => {
              throw new Error("private_native_error");
            },
          });
        const sample = closeNodeApiObservationSocket(socket, {
          close,
          code: 1000,
          reason: "private_close_reason",
        });
        expect(sample.outcome).toBe("transport_failed");
        expect(socket.terminate).toHaveBeenCalledOnce();
        expect(JSON.stringify(sample)).not.toMatch(/private/u);
      }),
  );
});
