import { Effect, Logger, Metric } from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "./errors/index.js";
import {
  recordRejectedRequest,
  recordResponseTransportLoss,
  responseTransportLossReason,
} from "./observability.js";

describe("Node observability IPC accounting", () => {
  it("maps only closed response-transport-loss reasons", () => {
    expect(responseTransportLossReason("transport_failed")).toBe(
      "transport_failed",
    );
    expect(responseTransportLossReason("deadline_exceeded")).toBe(
      "deadline_exceeded",
    );
    expect(responseTransportLossReason("authentication_failed")).toBe(
      "transport_failed",
    );
  });

  it("meters response transport loss separately from request rejection", () => {
    const logMessages: unknown[] = [];
    const logger = Logger.make(({ message }) => {
      logMessages.push(message);
    });
    return Effect.runPromise(
      Effect.gen(function* () {
        yield* recordResponseTransportLoss("transport_failed");
        yield* recordResponseTransportLoss("deadline_exceeded");
        yield* recordResponseTransportLoss(
          makeNodeRuntimeError(
            "authentication_failed",
            "token=secret bearer material",
          ).code,
        );
        yield* recordRejectedRequest("saturated");
        const snapshots = yield* Metric.snapshot;
        const losses = snapshots.find(
          ({ id }) => id === "maia_node_response_transport_losses_total",
        );
        const rejected = snapshots.find(
          ({ id }) => id === "maia_node_rejected_requests_total",
        );
        expect(losses?.type).toBe("Frequency");
        expect(rejected?.type).toBe("Frequency");
        if (losses?.type !== "Frequency" || rejected?.type !== "Frequency") {
          return yield* Effect.die("missing IPC frequency metrics");
        }
        expect(losses.state.occurrences.get("transport_failed")).toBe(2);
        expect(losses.state.occurrences.get("deadline_exceeded")).toBe(1);
        expect(losses.state.occurrences.get("authentication_failed")).toBe(
          undefined,
        );
        expect(rejected.state.occurrences.get("saturated")).toBe(1);
        expect(rejected.state.occurrences.get("transport_failed") ?? 0).toBe(0);
      }).pipe(
        Effect.provide(Logger.layer([logger])),
        Effect.provideService(Metric.MetricRegistry, new Map()),
      ),
    ).then(() => {
      expect(logMessages).toEqual([
        [
          "maia.node.ipc_response_transport_failed",
          new Map<string, unknown>([["code", "transport_failed"]]),
        ],
        [
          "maia.node.ipc_response_transport_failed",
          new Map<string, unknown>([["code", "deadline_exceeded"]]),
        ],
        [
          "maia.node.ipc_response_transport_failed",
          new Map<string, unknown>([["code", "transport_failed"]]),
        ],
      ]);
      expect(JSON.stringify(logMessages)).not.toMatch(
        /secret|token|bearer|auth/iu,
      );
    });
  });
});
