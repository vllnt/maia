import {
  type FailureDetail,
  MAX_SESSION_ATTACH_BATCH_RECORDS,
  MAX_SESSION_ATTACH_REPLAY_BYTES,
  MAX_SESSION_ATTACH_REPLAY_RECORDS,
  type SessionStreamRecord,
  type SessionTurnStatus,
} from "@maiaos/protocol";
import {
  Cause,
  Clock,
  Data,
  DateTime,
  Duration,
  Effect,
  Metric,
  Queue,
  type Scope,
} from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import type { SessionStreamDatabaseOperations } from "./database-operations.js";
import { followHtmlPages, type SessionFileReader } from "./html.js";
import {
  SESSION_ATTACH_QUEUE_BYTES,
  SESSION_ATTACH_QUEUE_RECORDS,
  SESSION_STREAM_DURABLE_BATCH_RECORDS,
  SESSION_STREAM_DURABLE_PERIOD_MILLISECONDS,
  SESSION_STREAM_LIVE_COALESCE_MILLISECONDS,
  SESSION_STREAM_MAX_BACKOFF_DOUBLINGS,
  SESSION_STREAM_MAX_PENDING_DURABLE_BYTES,
  SESSION_STREAM_MAX_PENDING_DURABLE_RECORDS,
} from "./policy.js";
import {
  type SessionItemSink,
  type SessionStreamPosition,
  SessionStreamState,
} from "./state/index.js";

/** One active Session's writer: the scheduler reports turns, the adapter items. */
export type SessionStreamIngest = {
  readonly items: SessionItemSink;
  /**
   * Ends once every item this ingest still derives from a reported one is in
   * the stream; a turn's owner waits for it before it completes the turn.
   */
  readonly settled?: Effect.Effect<void>;
  readonly turnCompleted: (
    status: SessionTurnStatus,
    failure?: FailureDetail,
  ) => void;
  readonly turnStarted: (turnId: string) => void;
  /**
   * Closes the open items of a turn whose agent process ended, with what they
   * streamed, and leaves the turn open: it continues as itself.
   */
  readonly turnSuspended: () => void;
};

/** An attachment fell further behind than its queue bounds allow. */
export class SessionAttachOverflow extends Data.TaggedError(
  "SessionAttachOverflow",
) {}

type QueuedRecord = {
  readonly bytes: number;
  readonly record: SessionStreamRecord;
};

type Subscriber = {
  bytes: number;
  readonly queue: Queue.Queue<QueuedRecord, Cause.Done | SessionAttachOverflow>;
};

type Entry = {
  ingests: number;
  readonly state: SessionStreamState;
  readonly subscribers: Set<Subscriber>;
};

export type SessionStreamCatchUp = {
  readonly mode: "replay" | "snapshot";
  readonly records: readonly SessionStreamRecord[];
};

/** One attachment: the position it synchronizes to, its catch-up and its live records. */
export type SessionStreamAttachment = {
  /**
   * Records after `afterSequence` up to the position, or, without a cursor or
   * past the replay bounds, a bounded snapshot the client restarts from.
   */
  readonly catchUp: (
    afterSequence?: number,
  ) => Effect.Effect<SessionStreamCatchUp, NodeRuntimeError>;
  readonly position: SessionStreamPosition;
  /** The next 1 to 64 live records after the position, in sequence order. */
  readonly take: Effect.Effect<
    readonly SessionStreamRecord[],
    Cause.Done | SessionAttachOverflow
  >;
};

export type SessionStreamHub = {
  readonly attach: (
    sessionId: string,
  ) => Effect.Effect<SessionStreamAttachment, NodeRuntimeError, Scope.Scope>;
  /** The Node instance that assigns sequences; a new epoch means a restart. */
  readonly epoch: string;
  /**
   * With `worktree`, the Session's working directory, the ingest also
   * reports the HTML pages the agent writes there.
   */
  readonly openIngest: (
    sessionId: string,
    worktree?: string,
  ) => Effect.Effect<SessionStreamIngest, NodeRuntimeError, Scope.Scope>;
  /**
   * Settles the turns the stop cut that the start did not continue. Call it
   * once the start has continued the turns it may, before any Session runs.
   */
  readonly settleCut: Effect.Effect<void, NodeRuntimeError>;
};

export type SessionStreamStore = Pick<
  SessionStreamDatabaseOperations,
  | "appendSessionStreamRecords"
  | "listSessionStreamRecords"
  | "listSessionStreamTail"
  | "measureSessionStreamRange"
  | "readSessionStreamHead"
  | "readSessionStreamItemStarts"
  | "settleDanglingSessionStreams"
>;

const durableCommits = Metric.counter(
  "maia_node_session_stream_durable_commits_total",
);
const durableDrops = Metric.counter(
  "maia_node_session_stream_durable_drops_total",
);
const attachOverflows = Metric.counter(
  "maia_node_session_stream_attach_overflows_total",
);

const recordBytes = (record: SessionStreamRecord): number =>
  Buffer.byteLength(JSON.stringify(record), "utf8");

const uniqueBySequence = (
  records: readonly SessionStreamRecord[],
): SessionStreamRecord[] =>
  [
    ...new Map(records.map((record) => [record.sequence, record])).values(),
  ].sort((left, right) => left.sequence - right.sequence);

type HubContext = {
  readonly durableWake: Queue.Queue<true>;
  readonly entries: Map<string, Entry>;
  readonly epoch: string;
  /** Consecutive durable commits that failed for every Session; it slows retries. */
  readonly failures: { count: number };
  /** The last sequence each Session used in this epoch, kept after its entry retires. */
  readonly lastAssigned: Map<string, number>;
  readonly liveWake: Queue.Queue<true>;
  readonly now: () => string;
  readonly pendingLive: Set<Entry>;
  /** Turns a stop cut whose journal turn stays open: the next start of one is its resume. */
  readonly resumable: Set<string>;
  /** Whether the Node is stopping: an ingest it ends leaves its turn open. */
  readonly stopping: Effect.Effect<boolean>;
  readonly store: SessionStreamStore;
};

const removeIdle = (context: HubContext, entry: Entry): void => {
  if (
    entry.ingests > 0 ||
    entry.subscribers.size > 0 ||
    entry.state.durable.length > 0 ||
    entry.state.dirty
  )
    return;
  context.lastAssigned.set(entry.state.sessionId, entry.state.lastAssigned);
  if (context.entries.get(entry.state.sessionId) === entry)
    context.entries.delete(entry.state.sessionId);
};

const markDirty = (context: HubContext, entry: Entry): void => {
  context.pendingLive.add(entry);
  Queue.offerUnsafe(context.liveWake, true);
  if (entry.state.durable.length > 0)
    Queue.offerUnsafe(context.durableWake, true);
};

const overflow = (entry: Entry, subscriber: Subscriber) =>
  Effect.gen(function* () {
    entry.subscribers.delete(subscriber);
    yield* Queue.fail(subscriber.queue, new SessionAttachOverflow());
    yield* Metric.update(attachOverflows, 1);
  });

/** Offers each record to every attachment without waiting; a full one must resync. */
const publish = (entry: Entry, records: readonly SessionStreamRecord[]) =>
  Effect.gen(function* () {
    if (records.length === 0 || entry.subscribers.size === 0) return;
    const queued = records.map((record) => ({
      bytes: recordBytes(record),
      record,
    }));
    const bytes = queued.reduce((total, next) => total + next.bytes, 0);
    const overflowed = [...entry.subscribers].filter((subscriber) => {
      if (
        Queue.sizeUnsafe(subscriber.queue) + queued.length >
          SESSION_ATTACH_QUEUE_RECORDS ||
        subscriber.bytes + bytes > SESSION_ATTACH_QUEUE_BYTES
      )
        return true;
      subscriber.bytes += bytes;
      queued.forEach((next) => Queue.offerUnsafe(subscriber.queue, next));
      return false;
    });
    yield* Effect.forEach(overflowed, (subscriber) =>
      overflow(entry, subscriber),
    );
  });

const publishPending = (context: HubContext) =>
  Effect.gen(function* () {
    const entries = [...context.pendingLive];
    context.pendingLive.clear();
    yield* Effect.forEach(entries, (entry) => {
      const records = entry.state.drain();
      if (entry.state.durable.length > 0)
        Queue.offerUnsafe(context.durableWake, true);
      return publish(entry, records).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            removeIdle(context, entry);
          }),
        ),
      );
    });
  });

const takeDurableBatch = (context: HubContext) => {
  const taken = new Map<Entry, number>();
  let room = SESSION_STREAM_DURABLE_BATCH_RECORDS;
  const records = [...context.entries.values()].flatMap((entry) => {
    const count = Math.min(room, entry.state.durable.length);
    room -= count;
    if (count > 0) taken.set(entry, count);
    return entry.state.durable.slice(0, count);
  });
  return { records, taken };
};

/** The count of oldest pending records beyond the record or byte bound. */
const excessPending = (records: readonly SessionStreamRecord[]): number => {
  let bytes = 0;
  const kept = records.toReversed().findIndex((record, index) => {
    bytes += recordBytes(record);
    return (
      index >= SESSION_STREAM_MAX_PENDING_DURABLE_RECORDS ||
      bytes > SESSION_STREAM_MAX_PENDING_DURABLE_BYTES
    );
  });
  return kept === -1 ? 0 : records.length - kept;
};

/** Keeps memory bounded while the store keeps failing, and counts the loss. */
const dropOverflowingPending = (context: HubContext) =>
  Effect.forEach([...context.entries.values()], (entry) => {
    const excess = excessPending(entry.state.durable);
    if (excess <= 0) return Effect.void;
    entry.state.durable.splice(0, excess);
    return Effect.logError(
      "maia.node.session_stream_durable_records_dropped",
      new Map<string, unknown>([
        ["reason", "pending_bound"],
        ["records", excess],
        ["sessionId", entry.state.sessionId],
      ]),
    ).pipe(Effect.andThen(Metric.update(durableDrops, excess)));
  });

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
const liveLane = (context: HubContext) =>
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

const durableLane = (context: HubContext) =>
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
const drainAll = (context: HubContext) =>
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

/**
 * Runs `use` on the Session's entry in one synchronous step, so no lane can
 * retire the entry between the lookup and the registration.
 */
const withEntry = <TValue>(
  context: HubContext,
  sessionId: string,
  use: (entry: Entry) => TValue,
) =>
  Effect.gen(function* () {
    const head = context.entries.has(sessionId)
      ? 0
      : yield* context.store.readSessionStreamHead(sessionId);
    return yield* Effect.sync(() => {
      const existing = context.entries.get(sessionId);
      if (existing !== undefined) return use(existing);
      // Read the memo here: an entry that retired after the head read above
      // recorded its last sequence, which the store may not hold yet.
      const entry: Entry = {
        ingests: 0,
        state: new SessionStreamState({
          epoch: context.epoch,
          lastSequence: Math.max(
            head,
            context.lastAssigned.get(sessionId) ?? 0,
          ),
          now: context.now,
          sessionId,
        }),
        subscribers: new Set(),
      };
      context.entries.set(sessionId, entry);
      return use(entry);
    });
  });

/** The first start of a turn the stop cut, in this epoch, is its resume. */
const resumedMark = (
  context: HubContext,
  turnId: string,
): "node_restart" | undefined =>
  context.resumable.delete(turnId) ? "node_restart" : undefined;

/** How the scheduler reports a turn's start, end or suspension to the stream. */
const turnReports = (
  context: HubContext,
  entry: Entry,
  after: () => void,
): Omit<SessionStreamIngest, "items" | "settled"> => ({
  turnCompleted: (status, failure) => {
    entry.state.turnCompleted(status, failure);
    after();
  },
  turnStarted: (turnId) => {
    entry.state.turnStarted(turnId, resumedMark(context, turnId));
    after();
  },
  turnSuspended: () => {
    entry.state.suspend();
    after();
  },
});

const ingestFor = (context: HubContext, entry: Entry): SessionStreamIngest => {
  const after = (): void => {
    markDirty(context, entry);
  };
  return {
    items: {
      itemCompleted: (input) => {
        entry.state.itemCompleted(input);
        after();
      },
      itemDelta: (input) => {
        entry.state.itemDelta(input);
        after();
      },
      itemStarted: (input) => {
        entry.state.itemStarted(input);
        after();
      },
    },
    ...turnReports(context, entry, after),
  };
};

const openIngest = (context: HubContext, sessionId: string) =>
  Effect.acquireRelease(
    withEntry(context, sessionId, (entry) => {
      entry.ingests += 1;
      return entry;
    }),
    (entry) =>
      context.stopping.pipe(
        Effect.map((stopping) => {
          if (stopping) entry.state.suspend();
          else entry.state.close();
          entry.ingests -= 1;
          markDirty(context, entry);
        }),
      ),
  ).pipe(Effect.map((entry) => ingestFor(context, entry)));

type Captured = {
  readonly pending: readonly SessionStreamRecord[];
  readonly position: SessionStreamPosition;
};

type CatchUpInput = {
  readonly captured: Captured;
  readonly context: HubContext;
  readonly sessionId: string;
};

const replay = (
  { captured, context, sessionId }: CatchUpInput,
  afterSequence: number,
) =>
  Effect.gen(function* () {
    const throughSequence = captured.position.sequence;
    const range = { afterSequence, sessionId, throughSequence };
    const pending = captured.pending.filter(
      (record) =>
        record.sequence > afterSequence && record.sequence <= throughSequence,
    );
    const stored = yield* context.store.measureSessionStreamRange(range);
    const bytes = pending.reduce(
      (total, record) => total + recordBytes(record),
      stored.bytes,
    );
    if (
      stored.records + pending.length > MAX_SESSION_ATTACH_REPLAY_RECORDS ||
      bytes > MAX_SESSION_ATTACH_REPLAY_BYTES
    )
      return;
    const records = yield* context.store.listSessionStreamRecords({
      ...range,
      limit: MAX_SESSION_ATTACH_REPLAY_RECORDS,
    });
    return uniqueBySequence([...records, ...pending]);
  });

/** The `item.started` records of open items a snapshot tail no longer holds. */
const missingOpenStarts = (
  { captured, context, sessionId }: CatchUpInput,
  tail: readonly SessionStreamRecord[],
) => {
  const present = new Set(
    tail.flatMap((record) =>
      record.type === "item.started" ? [record.itemId] : [],
    ),
  );
  const missing = captured.position.openItems
    .map((item) => item.itemId)
    .filter((itemId) => !present.has(itemId));
  const pending = captured.pending.filter(
    (record) =>
      record.type === "item.started" && missing.includes(record.itemId),
  );
  return context.store
    .readSessionStreamItemStarts(sessionId, missing)
    .pipe(Effect.map((stored) => [...stored, ...pending]));
};

/** The newest bounded records, plus the start of every item still open. */
const snapshot = (input: CatchUpInput) =>
  Effect.gen(function* () {
    const throughSequence = input.captured.position.sequence;
    const stored = yield* input.context.store.listSessionStreamTail({
      limit: MAX_SESSION_ATTACH_REPLAY_RECORDS,
      maximumBytes: MAX_SESSION_ATTACH_REPLAY_BYTES,
      sessionId: input.sessionId,
      throughSequence,
    });
    const tail = uniqueBySequence([
      ...stored,
      ...input.captured.pending.filter(
        (record) => record.sequence <= throughSequence,
      ),
    ]).slice(-MAX_SESSION_ATTACH_REPLAY_RECORDS);
    const starts = yield* missingOpenStarts(input, tail);
    return uniqueBySequence([...starts, ...tail]);
  });

const catchUp =
  (input: CatchUpInput) =>
  (
    afterSequence?: number,
  ): Effect.Effect<SessionStreamCatchUp, NodeRuntimeError> =>
    Effect.gen(function* () {
      const replayed =
        afterSequence === undefined
          ? undefined
          : yield* replay(input, afterSequence);
      if (replayed !== undefined) return { mode: "replay", records: replayed };
      return { mode: "snapshot", records: yield* snapshot(input) };
    });

const takeFrom = (subscriber: Subscriber) =>
  Queue.takeBetween(subscriber.queue, 1, MAX_SESSION_ATTACH_BATCH_RECORDS).pipe(
    Effect.map((queued) => {
      queued.forEach((next) => {
        subscriber.bytes -= next.bytes;
      });
      return queued.map((next) => next.record);
    }),
  );

const attach = (context: HubContext, sessionId: string) =>
  Effect.gen(function* () {
    const queue = yield* Queue.make<
      QueuedRecord,
      Cause.Done | SessionAttachOverflow
    >({ capacity: SESSION_ATTACH_QUEUE_RECORDS });
    const subscriber: Subscriber = { bytes: 0, queue };
    const captured = yield* Effect.acquireRelease(
      withEntry(context, sessionId, (entry) => {
        entry.subscribers.add(subscriber);
        return {
          entry,
          pending: [...entry.state.durable],
          position: entry.state.position(),
        };
      }),
      ({ entry }) =>
        Effect.sync(() => {
          entry.subscribers.delete(subscriber);
          removeIdle(context, entry);
        }).pipe(Effect.andThen(Queue.shutdown(queue))),
    );
    return {
      catchUp: catchUp({ captured, context, sessionId }),
      position: captured.position,
      take: takeFrom(subscriber),
    } satisfies SessionStreamAttachment;
  });

/** Record timestamps from the Effect clock, readable from synchronous code. */
const recordedNow = Clock.Clock.pipe(
  Effect.map(
    (clock) => (): string =>
      DateTime.formatIso(DateTime.makeUnsafe(clock.currentTimeMillisUnsafe())),
  ),
);

/**
 * The ingest that also reports the HTML pages the agent writes, for a hub
 * that reads files and a Session whose working directory the caller named.
 */
const openWithPages =
  (
    context: HubContext,
    readFile: SessionFileReader | undefined,
  ): SessionStreamHub["openIngest"] =>
  (sessionId, worktree) =>
    openIngest(context, sessionId).pipe(
      Effect.flatMap((ingest) =>
        readFile === undefined || worktree === undefined
          ? Effect.succeed(ingest)
          : followHtmlPages(ingest, { readFile, worktree }),
      ),
    );

/** Settles the cut turns the start left in flight or failed; keeps those that continue. */
const settleCut = (context: HubContext) =>
  context.store
    .settleDanglingSessionStreams({
      epoch: context.epoch,
      recordedAt: context.now(),
    })
    .pipe(
      Effect.map(({ kept }) => {
        [...context.resumable]
          .filter((turnId) => !kept.includes(turnId))
          .forEach((turnId) => context.resumable.delete(turnId));
      }),
    );

type HubInput = {
  readonly epoch: string;
  /** How the Node reads a file a Session wrote; without it no ingest follows pages. */
  readonly readFile?: SessionFileReader;
  /** Whether the Node is stopping; without it, every ingest that ends closes its turn. */
  readonly stopping?: Effect.Effect<boolean>;
  readonly store: SessionStreamStore;
};

/** Settles what an earlier epoch left open, and keeps the turns that may continue. */
const makeContext = Effect.fn("SessionStream.makeContext")(function* (
  input: HubInput,
): Effect.fn.Return<HubContext, NodeRuntimeError> {
  const now = yield* recordedNow;
  const settled = yield* input.store.settleDanglingSessionStreams({
    epoch: input.epoch,
    recordedAt: now(),
  });
  return {
    durableWake: yield* Queue.dropping<true>(1),
    entries: new Map(),
    epoch: input.epoch,
    failures: { count: 0 },
    lastAssigned: new Map(),
    liveWake: yield* Queue.dropping<true>(1),
    now,
    pendingLive: new Set(),
    resumable: new Set(settled.kept),
    stopping: input.stopping ?? Effect.succeed(false),
    store: input.store,
  };
});

/**
 * The Node's Session item streams: one writer per Session assigns the owner
 * sequence; a live lane publishes coalesced records to bounded attachment
 * queues, and a durable lane commits finished records in batched transactions.
 * Before any Session streams, it settles what an earlier epoch left open but
 * the turns a stop cut that may continue; `settleCut` settles those the start
 * does not continue.
 */
export const makeSessionStreamHub = Effect.fn("SessionStream.makeHub")(
  function* (
    input: HubInput,
  ): Effect.fn.Return<SessionStreamHub, NodeRuntimeError, Scope.Scope> {
    const context = yield* makeContext(input);
    yield* Effect.addFinalizer(() => drainAll(context));
    yield* Effect.forkScoped(liveLane(context));
    yield* Effect.forkScoped(durableLane(context));
    return {
      attach: (sessionId) => attach(context, sessionId),
      epoch: input.epoch,
      openIngest: openWithPages(context, input.readFile),
      settleCut: settleCut(context),
    };
  },
);
