import type { SessionStreamRecord } from "@maiaos/protocol";
import { Cause, Duration, Effect, Metric, Queue } from "effect";

import {
  durableCommits,
  durableDrops,
  type Entry,
  type HubContext,
} from "./context.js";
import {
  dropOverflowingPending,
  publishPending,
  removeIdle,
  takeDurableBatch,
} from "./pending.js";
import {
  SESSION_STREAM_DURABLE_BATCH_RECORDS,
  SESSION_STREAM_DURABLE_PERIOD_MILLISECONDS,
  SESSION_STREAM_LIVE_COALESCE_MILLISECONDS,
  SESSION_STREAM_MAX_BACKOFF_DOUBLINGS,
} from "./policy.js";

type EntryCommit = "committed" | "failed";

type RecordPass = {
  committed: number;
  readonly refused: SessionStreamRecord[];
};

/**
 * Commits records one at a time, in order. SQLite refusing a row (a
 * constraint: the row exists or cannot exist) drops that record with a logged
 * reason; any other failure stops the pass and keeps the rest pending.
 */
const commitOneByOne = (
  context: HubContext,
  batch: readonly SessionStreamRecord[],
  pass: RecordPass,
): Effect.Effect<RecordPass> =>
  Effect.suspend(() => {
    const index = pass.committed + pass.refused.length;
    const record = batch[index];
    if (record === undefined) return Effect.succeed(pass);
    return Effect.result(
      context.store.appendSessionStreamRecords([record]),
    ).pipe(
      Effect.flatMap((result) => {
        if (result._tag === "Success") pass.committed += 1;
        else if (result.failure.code === "storage_conflict")
          pass.refused.push(record);
        else return Effect.succeed(pass);
        return commitOneByOne(context, batch, pass);
      }),
    );
  });

const isolateRefused = (
  context: HubContext,
  entry: Entry,
  batch: readonly SessionStreamRecord[],
) =>
  Effect.gen(function* () {
    const pass = yield* commitOneByOne(context, batch, {
      committed: 0,
      refused: [],
    });
    const settled = pass.committed + pass.refused.length;
    entry.state.durable.splice(0, settled);
    if (pass.refused.length > 0) {
      yield* Effect.logError(
        "maia.node.session_stream_durable_records_dropped",
        new Map<string, unknown>([
          ["reason", "refused_by_store"],
          ["records", pass.refused.length],
          ["sequences", pass.refused.map((record) => record.sequence)],
          ["sessionId", entry.state.sessionId],
        ]),
      );
      yield* Metric.update(durableDrops, pass.refused.length);
    }
    return settled === 0
      ? ("failed" satisfies EntryCommit)
      : ("committed" satisfies EntryCommit);
  });

/** One Session's share of a failed batch, so its records cannot block others. */
const commitEntry = (context: HubContext, entry: Entry, count: number) =>
  Effect.gen(function* () {
    const batch = entry.state.durable.slice(0, count);
    const committed = yield* Effect.result(
      context.store.appendSessionStreamRecords(batch),
    );
    if (committed._tag === "Success") {
      entry.state.durable.splice(0, count);
      return "committed" satisfies EntryCommit;
    }
    return yield* isolateRefused(context, entry, batch);
  }).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        removeIdle(context, entry);
      }),
    ),
  );

const requeueRemaining = (context: HubContext) =>
  [...context.entries.values()].some((entry) => entry.state.durable.length > 0)
    ? Queue.offer(context.durableWake, true)
    : Effect.void;

/** After a failed batch, commits each Session apart and backs off if all fail. */
const recoverBatch = (
  context: HubContext,
  taken: ReadonlyMap<Entry, number>,
  code: string,
) =>
  Effect.gen(function* () {
    const outcomes = yield* Effect.forEach([...taken], ([entry, count]) =>
      commitEntry(context, entry, count),
    );
    if (outcomes.every((outcome) => outcome === "failed")) {
      context.failures.count += 1;
      yield* Effect.logWarning(
        "maia.node.session_stream_commit_failed",
        new Map<string, unknown>([
          ["code", code],
          ["failures", context.failures.count],
        ]),
      );
    } else context.failures.count = 0;
    yield* dropOverflowingPending(context);
    yield* requeueRemaining(context);
  });

/** One transaction for every Session's pending durable records. */
const commitPending = (context: HubContext) =>
  Effect.gen(function* () {
    const { records, taken } = takeDurableBatch(context);
    if (records.length === 0) return;
    const committed = yield* Effect.result(
      context.store.appendSessionStreamRecords(records),
    );
    if (committed._tag === "Failure")
      return yield* recoverBatch(context, taken, committed.failure.code);
    context.failures.count = 0;
    yield* Metric.update(durableCommits, 1);
    taken.forEach((count, entry) => {
      entry.state.durable.splice(0, count);
      removeIdle(context, entry);
    });
    yield* requeueRemaining(context);
  });

/** A lane logs a defect and keeps serving; it never ends while the hub lives. */
const supervised = (
  lane: string,
  step: Effect.Effect<void>,
): Effect.Effect<never> =>
  Effect.forever(
    step.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logError(
              "maia.node.session_stream_lane_failed",
              new Map<string, unknown>([
                ["cause", cause],
                ["lane", lane],
              ]),
            ),
      ),
    ),
  );

/**
 * Publishes as soon as a wake comes, then rests for the coalesce period: the
 * first records of a burst reach viewers at once, and what arrives while it
 * rests goes out together in the next publish.
 */
export const liveLane = (context: HubContext) =>
  supervised(
    "live",
    Queue.take(context.liveWake).pipe(
      Effect.andThen(publishPending(context)),
      Effect.andThen(
        Effect.sleep(
          Duration.millis(SESSION_STREAM_LIVE_COALESCE_MILLISECONDS),
        ),
      ),
    ),
  );

/** The commit period, doubled after each failure that hit every Session. */
const durableDelay = (context: HubContext) =>
  Duration.millis(
    SESSION_STREAM_DURABLE_PERIOD_MILLISECONDS *
      2 **
        Math.min(context.failures.count, SESSION_STREAM_MAX_BACKOFF_DOUBLINGS),
  );

export const durableLane = (context: HubContext) =>
  supervised(
    "durable",
    Queue.take(context.durableWake).pipe(
      Effect.andThen(Effect.suspend(() => Effect.sleep(durableDelay(context)))),
      Effect.andThen(commitPending(context)),
    ),
  );

/**
 * At shutdown, closes open items, leaves the turns the stop cut open for the
 * next start, publishes what remains and commits every pending record it can.
 */
export const drainAll = (context: HubContext) =>
  Effect.gen(function* () {
    context.entries.forEach((entry) => {
      entry.state.suspend();
      context.pendingLive.add(entry);
    });
    yield* publishPending(context);
    const attempts = Math.ceil(
      ([...context.entries.values()].reduce(
        (total, entry) => total + entry.state.durable.length,
        0,
      ) +
        1) /
        SESSION_STREAM_DURABLE_BATCH_RECORDS,
    );
    yield* Effect.forEach(
      Array.from({ length: attempts }),
      () => commitPending(context),
      { discard: true },
    );
  });
