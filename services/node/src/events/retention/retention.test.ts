import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { cpus, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { describe } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  makeEventJournalDatabaseOperations,
  makeEventJournalStatus,
} from "../../storage/database/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import { appendEvent } from "../index.js";

import { retentionMaxAgeMs, retentionMaxBytes } from "./limits.js";
import { runEventPrunerOnce } from "./pruner.js";
import { rowOverheadBytes } from "./row-overhead.js";

/**
 * Opt-in benchmark of the retention pruner (`events.prune.*` metrics). It
 * prints one JSON line. Nothing here asserts a wall-clock time: the printed
 * samples are the activation evidence.
 */
const ISSUE_EVERY_MS = 5;
const PINNED_ROWS = 20_000;
/** Fewer overlapping appends than this say nothing about contention. */
const MIN_OVERLAP = 20;
const PAYLOAD = `{"p":"${"x".repeat(1000)}"}`;
/** 10% past the size limit, so the size-driven batches run beside the age-driven ones. */
const OLD_ROWS = Math.ceil(
  (retentionMaxBytes * 1.1) / (PAYLOAD.length + rowOverheadBytes),
);
const DAY_MS = 24 * 60 * 60 * 1000;

/** The issuer runs in its own process on a fixed schedule. Each sample holds the scheduled time, the time the issuer dispatched the append, the commit time and 1 when it failed. */
const ISSUER = `
import { DatabaseSync } from "node:sqlite";
const database = new DatabaseSync(process.argv[1]);
database.exec("PRAGMA busy_timeout = 1000");
const insert = database.prepare(
  "INSERT INTO domain_events(event_id, source, event_type, schema_version, ts_ms, recorded_at, aggregate_type, aggregate_id, aggregate_sequence, command_id, payload_json) VALUES (?, 'issuer', 'session.created', 1, ?, ?, 'session', 'issuer', ?, NULL, '{}')",
);
const origin = performance.timeOrigin;
const epoch = () => origin + performance.now();
const samples = [];
let failures = 0;
let firstError;
let sequence = 0;
let stopping = false;
process.stdin.on("data", () => { stopping = true; });
const first = epoch() + 50;
process.stdout.write("ready\\n");
const tick = () => {
  if (stopping) {
    process.stdout.write(JSON.stringify({ cpu: process.cpuUsage(), failures, firstError, samples }) + "\\n", () => process.exit(0));
    return;
  }
  const scheduled = first + sequence * ${String(ISSUE_EVERY_MS)};
  const dispatched = epoch();
  sequence += 1;
  try {
    const now = Date.now();
    database.exec("BEGIN IMMEDIATE");
    insert.run("event_" + String(sequence).padStart(26, "0"), now, new Date(now).toISOString(), sequence);
    database.exec("COMMIT");
    samples.push([scheduled, dispatched, epoch()]);
  } catch (error) {
    failures += 1;
    firstError ??= String(error);
    try { database.exec("ROLLBACK"); } catch {}
    samples.push([scheduled, dispatched, epoch(), 1]);
  }
  setTimeout(tick, Math.max(0, first + sequence * ${String(ISSUE_EVERY_MS)} - epoch()));
};
setTimeout(tick, 50);
`;

const epoch = (): number => performance.timeOrigin + performance.now();

type Window = readonly [number, number];
type Issued = {
  readonly cpu: { readonly system: number; readonly user: number };
  readonly failures: number;
  readonly firstError?: string;
  readonly samples: readonly (readonly [number, number, number, number?])[];
};

const percentile = (values: readonly number[], fraction: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  return (
    sorted[
      Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)
    ] ?? 0
  );
};

const summary = (values: readonly number[]) => ({
  count: values.length,
  max: Math.round(Math.max(0, ...values) * 100) / 100,
  p50: Math.round(percentile(values, 0.5) * 100) / 100,
  p99: Math.round(percentile(values, 0.99) * 100) / 100,
});

const openFile = (path: string): DatabaseSync => {
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, new Date().toISOString());
  return database;
};

const fill = (database: DatabaseSync, rows: number): void => {
  const recordedAt = new Date(Date.now() - 30 * DAY_MS).toISOString();
  database.exec("BEGIN IMMEDIATE");
  Array.from({ length: rows }, (_, index) => index).forEach((index) => {
    appendEvent(database, {
      aggregateId: "old",
      aggregateSequence: BigInt(index + 1),
      aggregateType: "session",
      kind: "session.created",
      payloadJson: PAYLOAD,
      recordedAt,
      version: 1,
    });
  });
  database.exec("COMMIT");
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
};

const startIssuer = async (path: string) => {
  const child = spawn(
    process.execPath,
    ["--input-type=module", "-e", ISSUER, path],
    {
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  let output = "";
  await new Promise<void>((resolve, reject) => {
    child.once("exit", (code) => {
      reject(
        new Error(
          `The issuer exited with ${String(code)} before it was ready.`,
        ),
      );
    });
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes("ready")) resolve();
    });
  });
  return async (): Promise<Issued> => {
    child.stdin.write("stop\n");
    await new Promise((resolve) => child.once("close", resolve));
    const line = output.split("\n").find((entry) => entry.startsWith("{"));
    return JSON.parse(line ?? "{}") as Issued;
  };
};

const wal = (path: string): number => {
  try {
    return statSync(`${path}-wal`).size;
  } catch {
    return 0;
  }
};

/** Append latency runs from dispatch to commit; overlap counts the appends dispatched or running inside a batch. A failed append counts as a failure, never in a latency. */
const describeAppends = (issued: Issued, windows: readonly Window[]) => {
  const committed = issued.samples.filter((sample) => sample[3] !== 1);
  const overlapping = committed.filter(([, dispatched, end]) =>
    windows.some(([from, to]) => dispatched < to && end > from),
  );
  const latency = (list: Issued["samples"]) =>
    list.map(([, dispatched, end]) => end - dispatched);
  return {
    all: summary(latency(committed)),
    dispatchLateness: summary(
      committed.map(([scheduled, dispatched]) => dispatched - scheduled),
    ),
    failures: issued.failures,
    firstError: issued.firstError,
    overlappingBatches: summary(latency(overlapping)),
    sufficientOverlap: overlapping.length >= MIN_OVERLAP,
  };
};

const environment = () => ({
  cpuThreads: cpus().length,
  node: process.version,
  platform: platform(),
});

/** The collector passes the revision it measures; a direct run reports none. */
const revision = (): string =>
  process.env.MAIA_NODE_RUN_PRUNE_BENCHMARK_REVISION ?? "unset";

const timedStore = (database: DatabaseSync, path: string) =>
  Effect.gen(function* () {
    const semaphore = yield* Semaphore.make(1);
    const status = makeEventJournalStatus(database);
    const operations = makeEventJournalDatabaseOperations(
      database,
      semaphore,
      status,
    );
    const batches: Window[] = [];
    const truncates: Window[] = [];
    /** CPU milliseconds of this process for each prune batch. */
    const batchCpu: number[] = [];
    const withCpu = <TValue, TError>(
      effect: Effect.Effect<TValue, TError>,
    ): Effect.Effect<TValue, TError> =>
      Effect.suspend(() => {
        const before = process.cpuUsage();
        return effect.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              const used = process.cpuUsage(before);
              batchCpu.push((used.user + used.system) / 1000);
            }),
          ),
        );
      });
    const around = <TValue, TError>(
      into: Window[],
      effect: Effect.Effect<TValue, TError>,
    ): Effect.Effect<TValue, TError> =>
      Effect.suspend(() => {
        const started = epoch();
        return effect.pipe(
          Effect.ensuring(Effect.sync(() => into.push([started, epoch()]))),
        );
      });
    return {
      batchCpu,
      batches,
      path,
      store: {
        ...operations,
        checkpointEventJournal: () =>
          around(truncates, operations.checkpointEventJournal()),
        pruneEventJournalBatch: (
          input: Parameters<typeof operations.pruneEventJournalBatch>[0],
        ) => around(batches, withCpu(operations.pruneEventJournalBatch(input))),
      },
      truncates,
    };
  });

/** Event-loop delay of this process while a scenario runs, in milliseconds. */
const watchLoop = () => {
  const histogram = monitorEventLoopDelay({ resolution: 5 });
  histogram.enable();
  return () => {
    histogram.disable();
    return {
      max: Math.round(histogram.max / 1e4) / 100,
      p99: Math.round(histogram.percentile(99) / 1e4) / 100,
    };
  };
};

const length = (windows: readonly Window[]) =>
  windows.map(([from, to]) => to - from);

/** True when the lowest row is inside the age limit: one indexed read, so it adds nothing measurable to a window. */
const prunedOut = (database: DatabaseSync): boolean => {
  const oldest = database
    .prepare(
      "SELECT ts_ms AS oldest FROM domain_events ORDER BY global_sequence LIMIT 1",
    )
    .get()?.oldest;
  return typeof oldest !== "number" || oldest >= Date.now() - retentionMaxAgeMs;
};

/** The runs a scenario measures: size-driven batches first, then expired rows at one batch per run. */
const MEASURED_RUNS = 200;

/**
 * Runs the pruner until no row is older than the age limit or the measured
 * runs end; returns whether the last checkpoint stayed blocked. This harness
 * spaces runs 50 ms apart, much tighter than the real 10 s (over the size
 * limit) and 60 s (within it) delays between runs; the real 50 ms
 * separates the batches inside one run. Runs with no gap would starve the
 * issuer, which no real schedule does. A journal that the issuer
 * keeps at its size limit never runs out of expired rows, so the run count
 * bounds the scenario.
 */
const pruneAll = (
  database: DatabaseSync,
  store: Parameters<typeof runEventPrunerOnce>[0],
  progress: { readonly blocked: boolean; readonly runs: number },
): Effect.Effect<boolean, NodeRuntimeError> =>
  progress.runs === 0 || prunedOut(database)
    ? Effect.succeed(progress.blocked)
    : runEventPrunerOnce(store, progress.blocked).pipe(
        Effect.tap(() => Effect.sleep("50 millis")),
        Effect.flatMap((blocked) =>
          pruneAll(database, store, { blocked, runs: progress.runs - 1 }),
        ),
      );

const contested = Effect.gen(function* () {
  const directory = mkdtempSync(join(tmpdir(), "maia-prune-bench-"));
  const path = join(directory, "node.sqlite");
  try {
    const database = openFile(path);
    fill(database, OLD_ROWS);
    const { batchCpu, batches, store, truncates } = yield* timedStore(
      database,
      path,
    );
    const stop = yield* Effect.promise(() => startIssuer(path));
    yield* Effect.sleep("500 millis");
    const stopLoop = watchLoop();
    const cpuBefore = process.cpuUsage();
    yield* pruneAll(database, store, { blocked: false, runs: MEASURED_RUNS });
    const cpu = process.cpuUsage(cpuBefore);
    const loopDelayMs = stopLoop();
    yield* Effect.sleep("500 millis");
    const issued = yield* Effect.promise(stop);
    database.close();
    return {
      appends: describeAppends(issued, batches),
      batchCpuMs: summary(batchCpu),
      cpuMs: {
        issuer: Math.round((issued.cpu.user + issued.cpu.system) / 1000),
        pruner: Math.round((cpu.user + cpu.system) / 1000),
      },
      loopDelayMs,
      pruneAndPassive: summary(length(batches)),
      rows: OLD_ROWS,
      truncate: summary(length(truncates)),
    };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

type ReleaseAttempt = { readonly blocked: boolean; readonly walBytes: number };

/** One checkpoint attempt per 100 ms after the reader ends, until one completes or the attempts run out. */
const retryRelease = (
  target: {
    readonly path: string;
    readonly store: Parameters<typeof runEventPrunerOnce>[0];
  },
  remaining: number,
  done: readonly ReleaseAttempt[],
): Effect.Effect<readonly ReleaseAttempt[], NodeRuntimeError> =>
  remaining === 0
    ? Effect.succeed(done)
    : runEventPrunerOnce(target.store, true).pipe(
        Effect.flatMap((blocked) => {
          const next = [...done, { blocked, walBytes: wal(target.path) }];
          return blocked
            ? Effect.sleep("100 millis").pipe(
                Effect.flatMap(() => retryRelease(target, remaining - 1, next)),
              )
            : Effect.succeed(next);
        }),
      );

const pinned = Effect.gen(function* () {
  const directory = mkdtempSync(join(tmpdir(), "maia-prune-bench-"));
  const path = join(directory, "node.sqlite");
  try {
    const database = openFile(path);
    fill(database, PINNED_ROWS);
    const { batchCpu, batches, store, truncates } = yield* timedStore(
      database,
      path,
    );
    const reader = new DatabaseSync(path);
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM domain_events").get();
    const stop = yield* Effect.promise(() => startIssuer(path));
    const stopLoop = watchLoop();
    const cpuBefore = process.cpuUsage();
    yield* pruneAll(database, store, { blocked: false, runs: MEASURED_RUNS });
    const blocked = yield* runEventPrunerOnce(store, true);
    const backlogBytes = wal(path);
    const blockedTruncates = truncates.length;
    reader.exec("COMMIT");
    reader.close();
    const attempts = yield* retryRelease({ path, store }, 5, []);
    const cpu = process.cpuUsage(cpuBefore);
    const loopDelayMs = stopLoop();
    const issued = yield* Effect.promise(stop);
    database.close();
    return {
      appends: describeAppends(issued, [...batches, ...truncates]),
      backlogBytes,
      batchCpuMs: summary(batchCpu),
      blockedWhilePinned: blocked,
      cpuMs: {
        issuer: Math.round((issued.cpu.user + issued.cpu.system) / 1000),
        pruner: Math.round((cpu.user + cpu.system) / 1000),
      },
      loopDelayMs,
      pinProven: blocked && backlogBytes > 0,
      pruneAndPassive: summary(length(batches)),
      releaseAttempts: attempts,
      releaseCleared: attempts.at(-1)?.blocked === false,
      releasedTruncate: summary(length(truncates.slice(blockedTruncates))),
      truncateWhilePinned: summary(
        length(truncates.slice(0, blockedTruncates)),
      ),
    };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

describe("event journal pruner benchmark", () => {
  it.live.runIf(process.env.MAIA_NODE_RUN_PRUNE_BENCHMARK === "1")(
    "prunes a backlog while an independent issuer appends",
    () =>
      Effect.gen(function* () {
        const contestedResult = yield* contested;
        const pinnedResult = yield* pinned;
        process.stdout.write(
          `${JSON.stringify({
            busyTimeoutMs: 1000,
            contested: contestedResult,
            cpuScope:
              "user+system ms. pruner: the test worker while it prunes, after the issuer's 500 ms warm-up. issuer: its whole lifetime, which also covers the warm-up and the wind-down.",
            environment: environment(),
            issueEveryMs: ISSUE_EVERY_MS,
            minimumOverlappingAppends: MIN_OVERLAP,
            pinned: pinnedResult,
            prune: "events.prune",
            revision: revision(),
          })}\n`,
        );
      }),
    600_000,
  );
});
