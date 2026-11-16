import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it as effectIt } from "@effect/vitest";
import { Effect, Logger, Metric } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it, vi } from "vitest";

import { makeNodeRuntimeError } from "./errors/index.js";
import {
  makeNodeObservability,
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

const scratchObservabilityPath = Effect.gen(function* () {
  const directory = yield* Effect.acquireRelease(
    Effect.tryPromise(() => mkdtemp(join(tmpdir(), "maia-observability-"))),
    (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
  );
  return join(directory, "events.ndjson");
});

const deliverDrainingLog = (flushBeforeClose: boolean) =>
  Effect.gen(function* () {
    const path = yield* scratchObservabilityPath;
    const observability = yield* makeNodeObservability(path);
    yield* Effect.logInfo("maia.node.draining").pipe(
      Effect.andThen(
        flushBeforeClose ? TestClock.adjust("50 millis") : Effect.void,
      ),
      Effect.provide(observability.layer),
      Effect.scoped,
    );
    yield* observability.drain;
    const records = (yield* Effect.promise(() => readFile(path, "utf8")))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { readonly message?: unknown });
    expect(
      records.filter(
        (record) =>
          Array.isArray(record.message) &&
          record.message[0] === "maia.node.draining",
      ),
    ).toHaveLength(1);
  }).pipe(Effect.scoped);

/**
 * The file sink drops a batch while three normal batches are pending, so a test
 * over a real Node cannot require its shutdown log under load. Here the flush
 * clock is the test's and nothing else is pending: either flush takes the log,
 * and it arrives once.
 */
describe("Node observability shutdown delivery", () => {
  effectIt.effect("delivers a log the final flush takes at close", () =>
    deliverDrainingLog(false),
  );

  effectIt.effect("delivers a log the periodic flush takes before close", () =>
    deliverDrainingLog(true),
  );
});

const recordTypesOf = (lines: readonly string[]): ReadonlySet<string> =>
  new Set(
    lines
      .filter((line) => line.startsWith("{"))
      .map((line) => (JSON.parse(line) as { recordType: string }).recordType),
  );

const captureStderr = Effect.acquireRelease(
  Effect.sync(() => {
    const chunks: string[] = [];
    const spy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        chunks.push(String(chunk));
        return true;
      });
    return { chunks, spy };
  }),
  ({ spy }) =>
    Effect.sync(() => {
      spy.mockRestore();
    }),
);

const emitEveryRecordType = (flushBeforeClose: boolean) =>
  Effect.gen(function* () {
    const path = yield* scratchObservabilityPath;
    const stderr = yield* captureStderr;
    const observability = yield* makeNodeObservability(path);
    yield* Effect.logInfo("maia.node.draining").pipe(
      Effect.andThen(recordRejectedRequest("saturated")),
      Effect.withSpan("maia.test.span"),
      Effect.andThen(
        flushBeforeClose ? TestClock.adjust("5 seconds") : Effect.void,
      ),
      Effect.provide(observability.layer),
      Effect.scoped,
    );
    yield* observability.drain;
    const fileLines = (yield* Effect.promise(() => readFile(path, "utf8")))
      .trim()
      .split("\n");
    const stderrLines = stderr.chunks.join("").trim().split("\n");
    expect(recordTypesOf(fileLines)).toEqual(
      new Set(["log", "metric-snapshot", "trace"]),
    );
    expect(recordTypesOf(stderrLines)).toEqual(new Set(["log"]));
  }).pipe(Effect.scoped);

/**
 * Under a service manager stderr lands in the journal and syslog, so it keeps
 * log records; metric snapshots and spans reach the file alone. The final
 * flush and the periodic flush take different writers, so each gets a test.
 */
describe("Node observability stderr", () => {
  effectIt.effect("keeps metric snapshots and spans off stderr at close", () =>
    emitEveryRecordType(false),
  );

  effectIt.effect(
    "keeps metric snapshots and spans off stderr in a periodic flush",
    () => emitEveryRecordType(true),
  );
});
