import { it } from "@effect/vitest";
import { Effect, Exit, Fiber, Metric, Tracer } from "effect";
import { TestClock } from "effect/testing";
import { expect, it as vitestIt } from "vitest";

import {
  combineTelemetryWriters,
  logRecordsOnly,
  makeTelemetryLayer,
} from "./layer.js";

it.effect("flushes structured logs when the Effect scope closes", () => {
  const batches: (readonly string[])[] = [];
  const oversizedSensitiveKey = `${"benign".repeat(700)}token`;
  const layer = makeTelemetryLayer({
    component: "test",
    flushWindow: "1 hour",
    write: (lines) =>
      Effect.sync(() => {
        batches.push(lines);
      }),
  });

  return Effect.logInfo(
    "maia.telemetry.ready",
    new Map<string, unknown>([
      ["apiKey", "api-key-must-never-appear"],
      ["privateKey", "private-key-must-never-appear"],
      ["token", "must-never-appear"],
      [oversizedSensitiveKey, "oversized-key-secret-must-never-appear"],
    ]),
  ).pipe(
    Effect.withSpan("telemetry.test"),
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() =>
      Effect.sync(() => {
        const records: unknown[] = batches
          .flat()
          .map((line) => JSON.parse(line) as unknown);
        expect(batches.flat().join("\n")).not.toContain("must-never-appear");
        expect(batches.flat().join("\n")).not.toContain(
          "api-key-must-never-appear",
        );
        expect(batches.flat().join("\n")).not.toContain(
          "private-key-must-never-appear",
        );
        expect(batches.flat().join("\n")).not.toContain(
          "oversized-key-secret-must-never-appear",
        );
        expect(batches.flat().join("\n")).toContain("[REDACTED]");
        expect(records).toContainEqual(
          expect.objectContaining({
            component: "test",
            level: "INFO",
            message: expect.arrayContaining([
              "maia.telemetry.ready",
              expect.objectContaining({
                apiKey: "[REDACTED]",
                privateKey: "[REDACTED]",
                token: "[REDACTED]",
              }),
            ]),
            recordType: "log",
            schemaVersion: "maia.observability/v1alpha1",
          }),
        );
        expect(records).toContainEqual(
          expect.objectContaining({
            component: "test",
            recordType: "trace",
          }),
        );
      }),
    ),
  );
});

it.effect("does not recursively trace the exporter pipeline", () => {
  const batches: (readonly string[])[] = [];
  const write = Effect.fn("Telemetry.test.exporter")(function* (
    lines: readonly string[],
  ) {
    yield* Effect.sync(() => {
      batches.push(lines);
    });
  });
  const layer = makeTelemetryLayer({
    component: "exporter-tracing-test",
    flushWindow: "1 hour",
    write,
  });

  return Effect.void.pipe(
    Effect.withSpan("maia.product.operation"),
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() =>
      Effect.sync(() => {
        const traceNames = batches
          .flat()
          .map((line) => JSON.parse(line) as Record<string, unknown>)
          .filter((record) => record.recordType === "trace")
          .map((record) => record.name);
        expect(traceNames).toEqual(["maia.product.operation"]);
      }),
    ),
  );
});

it.effect("records an interrupted span apart from a failed one", () => {
  const batches: (readonly string[])[] = [];
  const layer = makeTelemetryLayer({
    component: "outcome-test",
    flushWindow: "1 hour",
    write: (lines) =>
      Effect.sync(() => {
        batches.push(lines);
      }),
  });

  return Effect.all(
    [
      Effect.interrupt.pipe(Effect.withSpan("maia.test.interrupted")),
      Effect.fail("failed").pipe(Effect.withSpan("maia.test.failed")),
      Effect.void.pipe(Effect.withSpan("maia.test.succeeded")),
    ].map((span) => Effect.exit(span)),
  ).pipe(
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() =>
      Effect.sync(() => {
        const outcomes = batches
          .flat()
          .map((line) => JSON.parse(line) as Record<string, unknown>)
          .filter((record) => record.recordType === "trace")
          .map((record) => [record.name, record.outcome]);
        expect(outcomes).toEqual([
          ["maia.test.interrupted", "interrupted"],
          ["maia.test.failed", "failure"],
          ["maia.test.succeeded", "success"],
        ]);
      }),
    ),
  );
});

it.effect("routes every signal finalizer through final delivery", () => {
  const finalBatches: (readonly string[])[] = [];
  const normalBatches: (readonly string[])[] = [];
  const layer = makeTelemetryLayer({
    component: "final-delivery-test",
    finalWrite: (lines) =>
      Effect.sync(() => {
        finalBatches.push(lines);
      }),
    flushWindow: "1 hour",
    metricWindow: "1 hour",
    write: (lines) =>
      Effect.sync(() => {
        normalBatches.push(lines);
      }),
  });
  const counter = Metric.counter("maia_final_delivery_test_total", {
    incremental: true,
  });

  return Effect.all([
    Effect.logInfo("maia.final_delivery"),
    Metric.update(counter, 1),
  ]).pipe(
    Effect.withSpan("maia.final_delivery.operation"),
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() =>
      Effect.sync(() => {
        const recordTypes = finalBatches
          .flat()
          .map((line) => JSON.parse(line) as Record<string, unknown>)
          .map((record) => record.recordType);
        expect(normalBatches).toEqual([]);
        expect(recordTypes).toEqual(
          expect.arrayContaining(["log", "metric-snapshot", "trace"]),
        );
      }),
    ),
  );
});

it.effect("preserves bounded frequency counts in metric snapshots", () => {
  const batches: (readonly string[])[] = [];
  const layer = makeTelemetryLayer({
    component: "frequency-metric-test",
    flushWindow: "1 hour",
    metricWindow: "1 hour",
    write: (lines) =>
      Effect.sync(() => {
        batches.push(lines);
      }),
  });
  const frequency = Metric.frequency("maia_frequency_metric_test_total", {
    preregisteredWords: ["connection_limit"],
  });

  return Metric.update(frequency, "connection_limit").pipe(
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() =>
      Effect.sync(() => {
        const records = batches
          .flat()
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(records).toContainEqual(
          expect.objectContaining({
            metrics: expect.arrayContaining([
              expect.objectContaining({
                id: "maia_frequency_metric_test_total",
                state: expect.objectContaining({
                  occurrences: { ["connection_limit"]: 1 },
                }),
                type: "Frequency",
              }),
            ]),
            recordType: "metric-snapshot",
          }),
        );
      }),
    ),
  );
});

it.effect("preserves bounded histogram and summary tuples", () => {
  const batches: (readonly string[])[] = [];
  const layer = makeTelemetryLayer({
    component: "distribution-metric-test",
    flushWindow: "1 hour",
    metricWindow: "1 hour",
    write: (lines) =>
      Effect.sync(() => {
        batches.push(lines);
      }),
  });
  const histogram = Metric.withAttributes(
    Metric.histogram("maia_histogram_metric_test", {
      boundaries: [10, 20],
    }),
    { phase: "startup" },
  );
  const summary = Metric.summary("maia_summary_metric_test", {
    maxAge: "1 hour",
    maxSize: 8,
    quantiles: [0.5],
  });

  return Effect.all([
    Metric.update(histogram, 15),
    Metric.update(summary, 15),
  ]).pipe(
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() =>
      Effect.sync(() => {
        const records = batches
          .flat()
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        const snapshots = records.flatMap((record) =>
          Array.isArray(record.metrics) ? (record.metrics as unknown[]) : [],
        );
        expect(snapshots).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              attributes: { phase: "startup" },
              id: "maia_histogram_metric_test",
              state: expect.objectContaining({
                buckets: expect.arrayContaining([
                  [10, 0],
                  [20, 1],
                ]),
              }),
              type: "Histogram",
            }),
            expect.objectContaining({
              id: "maia_summary_metric_test",
              state: expect.objectContaining({ quantiles: [[0.5, 15]] }),
              type: "Summary",
            }),
          ]),
        );
      }),
    ),
  );
});

it.effect(
  "keeps every metric snapshot structured under registry pressure",
  () => {
    const batches: (readonly string[])[] = [];
    const layer = makeTelemetryLayer({
      component: "metric-registry-pressure-test",
      flushWindow: "1 hour",
      metricWindow: "1 hour",
      write: (lines) =>
        Effect.sync(() => {
          batches.push(lines);
        }),
    });
    const boundaries = Array.from({ length: 64 }, (_, index) => index + 1);
    const histograms = Array.from({ length: 12 }, (_, index) =>
      Metric.histogram(`maia_metric_pressure_${String(index)}`, { boundaries }),
    );

    return Effect.forEach(
      histograms,
      (histogram) => Metric.update(histogram, 32),
      { discard: true },
    ).pipe(
      Effect.provide(layer),
      Effect.scoped,
      Effect.tap(() =>
        Effect.sync(() => {
          const records = batches
            .flat()
            .map((line) => JSON.parse(line) as Record<string, unknown>)
            .filter((record) => record.recordType === "metric-snapshot");
          const snapshots = records.flatMap((record) =>
            Array.isArray(record.metrics) ? (record.metrics as unknown[]) : [],
          );

          expect(snapshots).toHaveLength(histograms.length);
          expect(
            snapshots.every(
              (snapshot) =>
                typeof snapshot === "object" &&
                snapshot !== null &&
                "type" in snapshot &&
                snapshot.type === "Histogram" &&
                "state" in snapshot &&
                typeof snapshot.state === "object" &&
                snapshot.state !== null &&
                "buckets" in snapshot.state &&
                Array.isArray(snapshot.state.buckets),
            ),
          ).toBe(true);
          expect(batches.flat().join("\n")).not.toContain("[TRUNCATED]");
        }),
      ),
    );
  },
);

it.effect("does not evaluate hostile object accessors", () => {
  let getterReads = 0;
  let descriptorReads = 0;
  const hostile: Record<string, unknown> = {};
  Array.from({ length: 1000 }, (_, index) => index).forEach((index) => {
    Object.defineProperty(hostile, `field_${String(index)}`, {
      enumerable: true,
      get() {
        getterReads += 1;
        if (index === 0) throw new Error("Getter must not execute.");
        return "private";
      },
    });
  });
  const observedHostile = new Proxy(hostile, {
    getOwnPropertyDescriptor: (target, property) => {
      descriptorReads += 1;
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
  });
  const batches: (readonly string[])[] = [];
  const layer = makeTelemetryLayer({
    component: "hostile-object-test",
    flushWindow: "1 hour",
    write: (lines) =>
      Effect.sync(() => {
        batches.push(lines);
      }),
  });

  return Effect.logInfo(
    "maia.telemetry.hostile",
    new Map<string, unknown>([["hostile", observedHostile]]),
  ).pipe(
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() =>
      Effect.sync(() => {
        expect(getterReads).toBe(0);
        expect(descriptorReads).toBe(0);
        expect(batches.flat().join("\n")).toContain("[UNSTRUCTURED_OBJECT]");
      }),
    ),
  );
});

it.effect("bounds high-cardinality Map iteration", () => {
  const highCardinality = new Map(
    Array.from({ length: 1000 }, (_, index) => [
      `field_${String(index)}`,
      index,
    ]),
  );
  const batches: (readonly string[])[] = [];
  const layer = makeTelemetryLayer({
    component: "high-cardinality-map-test",
    flushWindow: "1 hour",
    write: (lines) =>
      Effect.sync(() => {
        batches.push(lines);
      }),
  });

  return Effect.logInfo(
    "maia.telemetry.high_cardinality",
    new Map<string, unknown>([["highCardinality", highCardinality]]),
  ).pipe(
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() =>
      Effect.sync(() => {
        expect(batches.flat().join("\n")).toContain("field_63");
        expect(batches.flat().join("\n")).not.toContain("field_64");
      }),
    ),
  );
});

it.effect(
  "applies one traversal budget across a nested container graph",
  () => {
    const nestedBomb = Array.from({ length: 5 }).reduce<unknown>(
      (child, _, depth) =>
        new Map(
          Array.from({ length: 64 }, (__, index) => [
            `depth_${String(depth)}_field_${String(index)}`,
            child,
          ]),
        ),
      "leaf",
    );
    const batches: (readonly string[])[] = [];
    const layer = makeTelemetryLayer({
      component: "nested-budget-test",
      flushWindow: "1 hour",
      write: (lines) =>
        Effect.sync(() => {
          batches.push(lines);
        }),
    });
    return Effect.logInfo(
      "maia.telemetry.nested_bomb",
      new Map<string, unknown>([["nestedBomb", nestedBomb]]),
    ).pipe(
      Effect.provide(layer),
      Effect.scoped,
      Effect.tap(() =>
        Effect.sync(() => {
          const line = batches
            .flat()
            .find((entry) => entry.includes("maia.telemetry.nested_bomb"));
          expect(line).toContain("[TRUNCATED]");
          expect(Buffer.byteLength(line ?? "")).toBeLessThanOrEqual(64 * 1024);
          // One record reads 512 values, each written as a key; once they are
          // spent, the encoder marks the siblings in at most 7 open maps.
          const keys = (line ?? "").match(/"depth_\d_field_\d+":/gu)?.length;
          expect(keys).toBeGreaterThanOrEqual(500);
          expect(keys).toBeLessThanOrEqual(512 + 7 * 64);
        }),
      ),
    );
  },
);

it.effect("keeps encoding fallbacks inside the record contract", () => {
  const hostileMap = new Proxy(new Map<string, unknown>(), {});
  const batches: (readonly string[])[] = [];
  const layer = makeTelemetryLayer({
    component: "encoding-fallback-test",
    flushWindow: "1 hour",
    write: (lines) =>
      Effect.sync(() => {
        batches.push(lines);
      }),
  });

  return Effect.logInfo(
    "maia.telemetry.encoding_fallback",
    new Map<string, unknown>([["hostileMap", hostileMap]]),
  ).pipe(
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() =>
      Effect.sync(() => {
        const fallback = batches
          .flat()
          .map((line) => JSON.parse(line) as Record<string, unknown>)
          .find((record) => record.recordType === "internal-error");
        expect(fallback).toMatchObject({
          component: "telemetry",
          timestamp: expect.any(String),
        });
      }),
    ),
  );
});

it.effect("bounds span attributes and events at ingestion", () => {
  const batches: (readonly string[])[] = [];
  const layer = makeTelemetryLayer({
    component: "bounded-span-test",
    flushWindow: "1 hour",
    write: (lines) =>
      Effect.sync(() => {
        batches.push(lines);
      }),
  });
  const traced = Effect.gen(function* () {
    const span = yield* Effect.currentSpan;
    yield* Effect.sync(() => {
      Array.from({ length: 128 }, (_, index) => index).forEach((index) => {
        span.attribute(`attribute_${String(index)}`, index);
        span.event(`event_${String(index)}`, BigInt(index));
      });
    });
  }).pipe(Effect.withSpan("bounded-ingestion"));

  return traced.pipe(
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() =>
      Effect.sync(() => {
        const records = batches
          .flat()
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        const trace = records.find(
          (record) => record.name === "bounded-ingestion",
        );
        expect(trace).toMatchObject({
          droppedAttributes: 64,
          droppedEvents: 64,
          recordType: "trace",
        });
        expect(Object.keys(trace?.attributes ?? {})).toHaveLength(64);
        expect(trace?.events).toHaveLength(64);
      }),
    ),
  );
});

it.effect("normalizes hostile span graphs at ingestion", () => {
  let eventGetterReads = 0;
  let linkGetterReads = 0;
  const eventAttributes = new Proxy<Record<string, unknown>>(
    {},
    {
      getOwnPropertyDescriptor: () => {
        eventGetterReads += 1;
        throw new Error("Event attributes must not be enumerated.");
      },
    },
  );
  const linkAttributes = new Proxy<Record<string, unknown>>(
    { linkSecret: "link-secret-must-never-appear" },
    {
      get: (target, property, receiver): unknown => {
        linkGetterReads += 1;
        return Reflect.get(target, property, receiver) as unknown;
      },
    },
  );
  const link: Tracer.SpanLink = {
    attributes: linkAttributes,
    span: Tracer.externalSpan({
      spanId: "external-span",
      traceId: "external-trace",
    }),
  };
  const oversizedMap = new Map(
    Array.from({ length: 65 }, (_, index) => [
      `field_${String(index)}`,
      index === 0
        ? `${"x".repeat(5000)}span-tail-secret-must-never-appear`
        : index,
    ]),
  );
  const batches: (readonly string[])[] = [];
  const layer = makeTelemetryLayer({
    component: "normalized-span-test",
    flushWindow: "1 hour",
    write: (lines) =>
      Effect.sync(() => {
        batches.push(lines);
      }),
  });
  const traced = Effect.gen(function* () {
    const span = yield* Effect.currentSpan;
    yield* Effect.sync(() => {
      span.attribute("payload", oversizedMap);
      span.attribute("apiToken", "span-token-must-never-appear");
      span.event("hostile-event", 0n, eventAttributes);
    });
  }).pipe(Effect.withSpan("normalized-ingestion", { links: [link] }));

  return traced.pipe(
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() =>
      Effect.sync(() => {
        const encoded = batches.flat().join("\n");
        const records = batches
          .flat()
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        const trace = records.find(
          (record) => record.name === "normalized-ingestion",
        );
        expect(eventGetterReads).toBe(0);
        expect(linkGetterReads).toBe(0);
        expect(encoded).toContain("field_63");
        expect(encoded).not.toContain("field_64");
        expect(encoded).not.toContain("span-tail-secret-must-never-appear");
        expect(encoded).not.toContain("span-token-must-never-appear");
        expect(encoded).not.toContain("link-secret-must-never-appear");
        expect(trace).toMatchObject({
          droppedAttributes: 2,
          droppedEvents: 1,
          droppedLinks: 1,
          recordType: "trace",
        });
      }),
    ),
  );
});

it.effect("isolates metrics between telemetry layers", () => {
  const componentABatches: (readonly string[])[] = [];
  const componentBBatches: (readonly string[])[] = [];
  const componentALayer = makeTelemetryLayer({
    component: "component-a",
    flushWindow: "1 hour",
    metricWindow: "1 hour",
    write: (lines) =>
      Effect.sync(() => {
        componentABatches.push(lines);
      }),
  });
  const componentBLayer = makeTelemetryLayer({
    component: "component-b",
    flushWindow: "1 hour",
    metricWindow: "1 hour",
    write: (lines) =>
      Effect.sync(() => {
        componentBBatches.push(lines);
      }),
  });

  return Effect.gen(function* () {
    yield* Metric.update(Metric.counter("component_a_events_total"), 1).pipe(
      Effect.provide(componentALayer),
      Effect.scoped,
    );
    yield* Effect.void.pipe(Effect.provide(componentBLayer), Effect.scoped);
    expect(componentABatches.flat().join("\n")).toContain(
      "component_a_events_total",
    );
    expect(componentBBatches.flat().join("\n")).not.toContain(
      "component_a_events_total",
    );
  });
});

it.effect("rebuilds metric hooks for successive telemetry scopes", () => {
  const batches: (readonly string[])[] = [];
  const layer = makeTelemetryLayer({
    component: "successive-scope-test",
    flushWindow: "1 hour",
    metricWindow: "1 hour",
    write: (lines) =>
      Effect.sync(() => {
        batches.push(lines);
      }),
  });
  const runScope = () =>
    Metric.update(Metric.counter("successive_scope_events_total"), 1).pipe(
      Effect.provide(layer),
      Effect.scoped,
    );

  return Effect.gen(function* () {
    yield* runScope();
    yield* runScope();
    const snapshots = batches
      .flat()
      .filter((line) => line.includes("successive_scope_events_total"));
    expect(snapshots).toHaveLength(2);
  });
});

it.effect("bounds saturation and reports dropped records", () => {
  const batches: (readonly string[])[] = [];
  const layer = makeTelemetryLayer({
    component: "saturation-test",
    flushWindow: "1 hour",
    maxBufferRecords: 2,
    write: (lines) =>
      Effect.sync(() => {
        batches.push(lines);
      }),
  });

  return Effect.forEach(
    Array.from({ length: 10 }, (_, index) => index),
    (index) =>
      Effect.logInfo(
        "maia.telemetry.pressure",
        new Map<string, unknown>([["index", index]]),
      ),
    { discard: true },
  ).pipe(
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() =>
      Effect.sync(() => {
        const records = batches
          .flat()
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        const dropped = records.find(
          (record) => record.message === "maia.telemetry.buffer_saturated",
        );
        expect(dropped).toMatchObject({
          component: "saturation-test",
          level: "WARN",
          recordType: "log",
        });
        expect(records.length).toBeLessThanOrEqual(4);
      }),
    ),
  );
});

it.effect("isolates sink defects from the product scope", () => {
  const layer = makeTelemetryLayer({
    component: "failure-test",
    flushWindow: "1 hour",
    write: () => Effect.die(new Error("sink failed")),
  });

  return Effect.logInfo("maia.product.completed").pipe(
    Effect.provide(layer),
    Effect.scoped,
  );
});

it.effect("isolates synchronous sink throws from the product scope", () => {
  const layer = makeTelemetryLayer({
    component: "synchronous-failure-test",
    flushWindow: "1 hour",
    write: () => {
      throw new Error("sink construction failed");
    },
  });

  return Effect.logInfo("maia.product.completed").pipe(
    Effect.provide(layer),
    Effect.scoped,
  );
});

it.effect("isolates a synchronous fan-out writer from its peers", () => {
  let healthyWriterCalled = false;
  const write = combineTelemetryWriters([
    () => {
      throw new Error("fan-out writer construction failed");
    },
    () =>
      Effect.sync(() => {
        healthyWriterCalled = true;
      }),
  ]);

  return write(["record"]).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        expect(healthyWriterCalled).toBe(true);
      }),
    ),
  );
});

const recordTypesOf = (lines: readonly string[]) =>
  lines
    .map((line) => (JSON.parse(line) as { recordType: string }).recordType)
    .sort();

it.effect(
  "narrows a writer to log records while a sibling writer keeps every record",
  () => {
    const narrowed: string[] = [];
    const everything: string[] = [];
    const write = combineTelemetryWriters([
      logRecordsOnly((lines) =>
        Effect.sync(() => {
          narrowed.push(...lines);
        }),
      ),
      (lines) =>
        Effect.sync(() => {
          everything.push(...lines);
        }),
    ]);
    const layer = makeTelemetryLayer({
      component: "narrow-test",
      flushWindow: "1 hour",
      write,
    });

    return Effect.logInfo("maia.test.log").pipe(
      Effect.andThen(Metric.update(Metric.counter("maia_test_total"), 1)),
      Effect.withSpan("maia.test.span"),
      Effect.provide(layer),
      Effect.scoped,
      Effect.tap(() =>
        Effect.sync(() => {
          expect(recordTypesOf(everything)).toEqual(
            expect.arrayContaining(["log", "metric-snapshot", "trace"]),
          );
          expect(recordTypesOf(narrowed)).toEqual(["log"]);
        }),
      ),
    );
  },
);

vitestIt(
  "keeps only log and internal-error records in a narrowed writer",
  () => {
    const batches: (readonly string[])[] = [];
    const write = logRecordsOnly((lines) =>
      Effect.sync(() => {
        batches.push(lines);
      }),
    );
    const log = JSON.stringify({ recordType: "log" });
    const internalError = JSON.stringify({ recordType: "internal-error" });
    // A nested recordType, an unknown type, a missing type and a torn line are
    // not log records, even when their text looks like one.
    const lines = [
      JSON.stringify({ message: { recordType: "log" }, recordType: "trace" }),
      log,
      JSON.stringify({ recordType: "metric-snapshot" }),
      JSON.stringify({ recordType: "future-kind" }),
      JSON.stringify({ message: "no type" }),
      '{"recordType":"log"',
      internalError,
    ];

    Effect.runSync(write(lines));
    Effect.runSync(write([lines[0] ?? "", lines[2] ?? ""]));

    expect(batches).toEqual([[log, internalError]]);
  },
);

it.effect("flushes resource-finalizer logs before telemetry closes", () => {
  const batches: (readonly string[])[] = [];
  const layer = makeTelemetryLayer({
    component: "resource-finalizer-test",
    flushWindow: "1 hour",
    write: (lines) =>
      Effect.sync(() => {
        batches.push(lines);
      }),
  });
  const resource = Effect.acquireRelease(
    Effect.logInfo("maia.resource.acquired"),
    () => Effect.logInfo("maia.resource.released"),
  );

  return resource.pipe(
    Effect.scoped,
    Effect.provide(layer),
    Effect.scoped,
    Effect.tap(() =>
      Effect.sync(() => {
        const output = batches.flat().join("\n");
        expect(output).toContain("maia.resource.acquired");
        expect(output).toContain("maia.resource.released");
      }),
    ),
  );
});

it.effect("bounds a sink that never completes", () =>
  Effect.gen(function* () {
    const layer = makeTelemetryLayer({
      component: "hung-sink-test",
      flushWindow: "1 hour",
      sinkTimeout: "10 millis",
      write: () => Effect.never,
    });
    const program = yield* Effect.forkChild(
      Effect.logInfo("maia.product.completed").pipe(
        Effect.provide(layer),
        Effect.scoped,
      ),
    );
    yield* TestClock.adjust("9 millis");
    expect(program.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("1 millis");
    expect(Exit.isSuccess(yield* Fiber.await(program))).toBe(true);
  }),
);
