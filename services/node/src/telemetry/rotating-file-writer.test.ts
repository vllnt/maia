import {
  chmod,
  type FileHandle,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Effect, Exit, Fiber, Layer, Option, Scope } from "effect";
import { TestClock } from "effect/testing";
import { expect, it as vitestIt, vi } from "vitest";

import { makeTelemetryLayer } from "./layer.js";
import { makeBoundedPhysicalBatchWriter } from "./physical-batch-writer.js";
import { makePhysicalFileDropBuffer } from "./physical-file-drop-buffer.js";
import {
  makeRotatingFileTelemetryRuntime,
  makeRotatingFileTelemetryWriter,
} from "./rotating-file-writer.js";

const makeTemporaryDirectory = Effect.acquireRelease(
  Effect.tryPromise(() => mkdtemp(join(tmpdir(), "maia-telemetry-"))),
  (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
);

const inspectTelemetryFiles = Effect.fn("Telemetry.test.inspectFiles")(
  function* (directory: string) {
    const names = yield* Effect.promise(() => readdir(directory));
    const paths = names.map((name) => join(directory, name));
    const results = yield* Effect.all(
      paths.map((path) =>
        Effect.all({
          content: Effect.promise(() => readFile(path, "utf8")),
          metadata: Effect.promise(() => stat(path)),
        }),
      ),
    );
    return { names, results };
  },
);

it.effect("serializes private writes within rotation bounds", () =>
  Effect.gen(function* () {
    const directory = yield* makeTemporaryDirectory;
    const path = join(directory, "events.ndjson");
    const write = yield* makeRotatingFileTelemetryWriter(path, {
      archiveCount: 2,
      maxFileBytes: 1024,
    });
    const lines = Array.from({ length: 8 }, (_, index) =>
      JSON.stringify({ index, message: "x".repeat(600) }),
    );
    yield* Effect.forEach(lines, (line) => write([line]), {
      concurrency: 1,
      discard: true,
    });
    yield* write(["x".repeat(70 * 1024)]);

    const inspected = yield* inspectTelemetryFiles(directory);
    expect(inspected.names.sort()).toEqual([
      "events.ndjson",
      "events.ndjson.1",
      "events.ndjson.2",
    ]);
    expect(
      inspected.results.every(({ metadata }) => metadata.size <= 1024),
    ).toBe(true);
    expect(
      inspected.results.every(({ content }) => content.endsWith("\n")),
    ).toBe(true);
    const records = inspected.results.flatMap(({ content }) =>
      content
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    );
    expect(records.length).toBeGreaterThan(0);
    expect(
      records.find((record) => record.recordType === "internal-error"),
    ).toMatchObject({ timestamp: expect.any(String) });
    if (process.platform !== "win32") {
      expect(
        inspected.results.every(
          ({ metadata }) => (metadata.mode & 0o777) === 0o600,
        ),
      ).toBe(true);
    }
    expect(
      inspected.results.map(({ content }) => content).join("\n"),
    ).not.toContain("x".repeat(70 * 1024));
  }),
);

it.effect("persists one bounded batch in order", () =>
  Effect.gen(function* () {
    const directory = yield* makeTemporaryDirectory;
    const path = join(directory, "events.ndjson");
    const write = yield* makeRotatingFileTelemetryWriter(path);
    const lines = Array.from({ length: 128 }, (_, index) =>
      JSON.stringify({ index, recordType: "trace" }),
    );

    yield* write(lines);

    const persisted = (yield* Effect.promise(() => readFile(path, "utf8")))
      .trim()
      .split("\n");
    expect(persisted).toEqual(lines);
  }),
);

/**
 * Each record written on its own is one thread-pool round trip. Under load a
 * 66-record startup batch held the writer for 0.3 to 0.9 s, long enough for
 * the 50 ms flush to fill the three normal slots and drop the shutdown record.
 */
const countHandleWrites = Effect.acquireRelease(
  Effect.promise(async () => {
    const handle = await open(process.execPath, "r");
    await handle.close();
    return vi.spyOn(Object.getPrototypeOf(handle) as FileHandle, "writeFile");
  }),
  (writes) =>
    Effect.sync(() => {
      writes.mockRestore();
    }),
);

it.effect("writes a batch with one write", () =>
  Effect.gen(function* () {
    const directory = yield* makeTemporaryDirectory;
    const path = join(directory, "events.ndjson");
    const writes = yield* countHandleWrites;
    const write = yield* makeRotatingFileTelemetryWriter(path);
    const lines = Array.from({ length: 66 }, (_, index) =>
      JSON.stringify({ index, recordType: "log" }),
    );

    yield* write(lines);

    expect(writes).toHaveBeenCalledTimes(1);
    const persisted = (yield* Effect.promise(() => readFile(path, "utf8")))
      .trim()
      .split("\n");
    expect(persisted).toEqual(lines);
  }),
);

it.effect("writes one segment per file when a batch crosses the rotation", () =>
  Effect.gen(function* () {
    const directory = yield* makeTemporaryDirectory;
    const path = join(directory, "events.ndjson");
    const writes = yield* countHandleWrites;
    const write = yield* makeRotatingFileTelemetryWriter(path, {
      archiveCount: 2,
      maxFileBytes: 1024,
    });
    const lines = ["0", "1", "2", "3"].map((digit) => digit.repeat(399));

    yield* write(lines);

    expect(writes).toHaveBeenCalledTimes(2);
    const [current, archived] = yield* Effect.promise(() =>
      Promise.all([readFile(path, "utf8"), readFile(`${path}.1`, "utf8")]),
    );
    expect(current.trim().split("\n")).toEqual(lines.slice(2));
    expect(archived.trim().split("\n")).toEqual(lines.slice(0, 2));
  }),
);

/**
 * OBS-SHUT-1: a starved host made a file write outlast the sink timeout, the
 * trace flush handed the file writer a batch per window past its normal
 * slots, and the dropped batch held startup parents whose children were
 * already in the file.
 */
it.effect(
  "keeps every span of a burst while a slow file write outlasts the sink timeout",
  () =>
    Effect.gen(function* () {
      const directory = yield* makeTemporaryDirectory;
      const path = join(directory, "events.ndjson");
      let markFirstEntered: (() => void) | undefined;
      let releaseFirst: (() => void) | undefined;
      const firstEntered = new Promise<void>((resolve) => {
        markFirstEntered = resolve;
      });
      const firstBlocked = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let writes = 0;
      const file = yield* makeRotatingFileTelemetryRuntime(path, {
        beforePhysicalWrite: async () => {
          writes += 1;
          if (writes !== 1) return;
          markFirstEntered?.();
          await firstBlocked;
        },
      });
      const scope = yield* Scope.make();
      const telemetry = yield* Layer.buildWithScope(
        makeTelemetryLayer({
          component: "slow-file-test",
          finalWrite: file.writeFinal,
          flushWindow: "50 millis",
          metricWindow: "1 hour",
          sinkTimeout: "100 millis",
          write: file.write,
        }),
        scope,
      );
      const child = (index: number) =>
        Effect.void.pipe(Effect.withSpan(`maia.test.child-${String(index)}`));
      const parent = yield* Effect.forEach(
        [1, 2, 3, 4, 5],
        (index) =>
          child(index).pipe(Effect.andThen(Effect.sleep("150 millis"))),
        { discard: true },
      ).pipe(
        Effect.withSpan("maia.test.parent"),
        Effect.provide(telemetry),
        Effect.forkChild,
      );
      yield* TestClock.adjust("50 millis");
      yield* Effect.promise(() => firstEntered);
      yield* Effect.forEach(
        Array.from({ length: 80 }, () => "10 millis" as const),
        (step) => TestClock.adjust(step),
        { discard: true },
      );
      yield* Fiber.join(parent);
      releaseFirst?.();
      yield* Scope.close(scope, Exit.void);
      yield* file.drain;

      const records = (yield* Effect.promise(() => readFile(path, "utf8")))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(
        records.filter((record) =>
          String(record.message).includes("saturated"),
        ),
      ).toEqual([]);
      const traces = records.filter((record) => record.recordType === "trace");
      expect(traces.map((record) => record.name).sort()).toEqual([
        "maia.test.child-1",
        "maia.test.child-2",
        "maia.test.child-3",
        "maia.test.child-4",
        "maia.test.child-5",
        "maia.test.parent",
      ]);
      const spanIds = new Set(traces.map((record) => record.spanId));
      expect(
        traces.filter(
          (record) =>
            record.parentSpanId !== undefined &&
            !spanIds.has(record.parentSpanId),
        ),
      ).toEqual([]);
    }),
);

vitestIt("reserves final delivery slots under normal saturation", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const directory = yield* makeTemporaryDirectory;
      const path = join(directory, "events.ndjson");
      let markFirstEntered: (() => void) | undefined;
      let releaseFirst: (() => void) | undefined;
      let writes = 0;
      const firstEntered = new Promise<void>((resolve) => {
        markFirstEntered = resolve;
      });
      const firstBlocked = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const runtime = yield* makeRotatingFileTelemetryRuntime(path, {
        beforePhysicalWrite: async () => {
          writes += 1;
          if (writes !== 1) return;
          markFirstEntered?.();
          await firstBlocked;
        },
      });
      const first = yield* runtime
        .write(["first"])
        .pipe(Effect.interruptible, Effect.forkChild);
      yield* Effect.promise(() => firstEntered);

      const acceptedNormal = yield* Effect.forEach(
        ["second", "third"],
        (line) =>
          runtime
            .write([line])
            .pipe(Effect.interruptible, Effect.timeoutOption("10 millis")),
      );
      expect(acceptedNormal.every(Option.isNone)).toBe(true);
      const saturatedNormal = yield* runtime
        .write(["fourth"])
        .pipe(Effect.timeoutOption("10 millis"));
      expect(Option.isSome(saturatedNormal)).toBe(true);
      const acceptedFinal = yield* Effect.forEach(
        ["final-one", "final-two", "final-three"],
        (line) =>
          runtime
            .writeFinal([line])
            .pipe(Effect.interruptible, Effect.timeoutOption("10 millis")),
      );
      expect(acceptedFinal.every(Option.isNone)).toBe(true);
      const saturatedFinal = yield* runtime
        .writeFinal(["final-fourth"])
        .pipe(Effect.timeoutOption("10 millis"));
      expect(Option.isSome(saturatedFinal)).toBe(true);

      releaseFirst?.();
      yield* Fiber.join(first);
      yield* runtime.drain;
      const persisted = (yield* Effect.promise(() => readFile(path, "utf8")))
        .trim()
        .split("\n");
      expect(JSON.parse(persisted[0] ?? "{}") as unknown).toMatchObject({
        annotations: {
          droppedBatches: 2,
          droppedBytes:
            Buffer.byteLength("fourth") + Buffer.byteLength("final-fourth"),
          droppedRecords: 2,
        },
        message: "maia.telemetry.file_queue_saturated",
      });
      expect(persisted.slice(1)).toEqual([
        "first",
        "second",
        "third",
        "final-one",
        "final-two",
        "final-three",
      ]);
    }).pipe(Effect.scoped),
  );
});

it.effect("refuses to follow an observability symlink", () =>
  Effect.gen(function* () {
    if (process.platform === "win32") return;
    const directory = yield* makeTemporaryDirectory;
    const target = join(directory, "target.txt");
    const path = join(directory, "events.ndjson");
    yield* Effect.promise(() => writeFile(target, "original\n", "utf8"));
    yield* Effect.promise(() => chmod(target, 0o644));
    yield* Effect.promise(() => symlink(target, path));
    const write = yield* makeRotatingFileTelemetryWriter(path);
    yield* write(['{"recordType":"log"}']);

    expect(yield* Effect.promise(() => readFile(target, "utf8"))).toBe(
      "original\n",
    );
    expect((yield* Effect.promise(() => stat(target))).mode & 0o777).toBe(
      0o644,
    );
  }),
);

vitestIt("bounds physical writes after an Effect timeout", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      let releaseFirst: (() => void) | undefined;
      const firstBlocked = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const started: string[] = [];
      const written: string[] = [];
      let failures = 0;
      let saturations = 0;
      const physicalDrops = makePhysicalFileDropBuffer();
      const physicalWriter = makeBoundedPhysicalBatchWriter({
        maxPendingBatches: 2,
        onFailure: () => {
          failures += 1;
        },
        onRejected: (batch) => {
          physicalDrops.record([batch]);
        },
        onSaturation: () => {
          saturations += 1;
        },
        write: (batch: string) =>
          physicalDrops.write([batch], async (lines) => {
            started.push(batch);
            if (batch === "first") await firstBlocked;
            written.push(...lines);
          }),
      });
      const write = physicalWriter.enqueue;
      const first = write("first");
      if (first === undefined) throw new Error("The first write was rejected.");

      yield* Effect.promise(() => first).pipe(
        Effect.timeout("10 millis"),
        Effect.ignoreCause,
      );
      const second = write("second");
      const rejected = write("rejected");

      expect(second).toBeDefined();
      if (second === undefined)
        throw new Error("The second write was rejected.");
      expect(rejected).toBeUndefined();
      expect(started).toEqual(["first"]);
      expect(saturations).toBe(1);

      let drained = false;
      const drain = physicalWriter.awaitIdle().then(() => {
        drained = true;
      });
      yield* Effect.promise(() => Promise.resolve());
      expect(drained).toBe(false);

      releaseFirst?.();
      yield* Effect.promise(() => Promise.all([drain, first, second]));
      expect(drained).toBe(true);
      expect(started).toEqual(["first", "second"]);
      const physicalSummary = written
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .find(
          (record) => record.message === "maia.telemetry.file_queue_saturated",
        );
      expect(physicalSummary).toMatchObject({
        annotations: {
          droppedBatches: 1,
          droppedBytes: Buffer.byteLength("rejected"),
          droppedRecords: 1,
        },
        component: "telemetry",
        level: "WARN",
        recordType: "log",
        timestamp: expect.any(String),
      });
      expect(written).not.toContain("rejected");

      const resumed = write("resumed");
      expect(resumed).toBeDefined();
      if (resumed !== undefined) yield* Effect.promise(() => resumed);
      expect(started).toEqual(["first", "second", "resumed"]);
      expect(failures).toBe(0);

      yield* Effect.promise(physicalWriter.closeAndAwaitIdle);
      expect(write("closed")).toBeUndefined();
    }),
  );
});
