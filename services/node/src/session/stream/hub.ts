import {
  MAX_SESSION_ATTACH_BATCH_RECORDS,
  MAX_SESSION_ATTACH_REPLAY_BYTES,
  MAX_SESSION_ATTACH_REPLAY_RECORDS,
  type SessionStreamRecord,
} from "@maiaos/protocol";
import { type Cause, Clock, DateTime, Effect, Queue, type Scope } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import { drainAll, durableLane, liveLane } from "./commit.js";
import {
  type HubContext,
  type QueuedRecord,
  recordBytes,
  type SessionAttachOverflow,
  type SessionStreamAttachment,
  type SessionStreamCatchUp,
  type SessionStreamHub,
  type SessionStreamStore,
  type Subscriber,
  uniqueBySequence,
} from "./context.js";
import { followHtmlPages, type SessionFileReader } from "./html.js";
import { openIngest, withEntry } from "./ingest.js";
import { removeIdle } from "./pending.js";
import { SESSION_ATTACH_QUEUE_RECORDS } from "./policy.js";
import type { SessionStreamPosition } from "./state/index.js";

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

export type {
  SessionStreamAttachment,
  SessionStreamCatchUp,
  SessionStreamHub,
  SessionStreamIngest,
  SessionStreamStore,
} from "./context.js";
export { SessionAttachOverflow } from "./context.js";
