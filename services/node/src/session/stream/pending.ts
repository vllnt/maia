import type {
  FailureDetail,
  SessionStreamRecord,
  SessionTurnStatus,
} from "@maiaos/protocol";
import { type Cause, Data, Effect, Metric, Queue, type Scope } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import type { SessionStreamDatabaseOperations } from "./database-operations.js";
import {
  SESSION_ATTACH_QUEUE_BYTES,
  SESSION_ATTACH_QUEUE_RECORDS,
  SESSION_STREAM_DURABLE_BATCH_RECORDS,
  SESSION_STREAM_MAX_PENDING_DURABLE_BYTES,
  SESSION_STREAM_MAX_PENDING_DURABLE_RECORDS,
} from "./policy.js";
import type {
  SessionItemSink,
  SessionStreamPosition,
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

export type QueuedRecord = {
  readonly bytes: number;
  readonly record: SessionStreamRecord;
};

export type Subscriber = {
  bytes: number;
  readonly queue: Queue.Queue<QueuedRecord, Cause.Done | SessionAttachOverflow>;
};

export type Entry = {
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

export const durableCommits = Metric.counter(
  "maia_node_session_stream_durable_commits_total",
);
export const durableDrops = Metric.counter(
  "maia_node_session_stream_durable_drops_total",
);
const attachOverflows = Metric.counter(
  "maia_node_session_stream_attach_overflows_total",
);

export const recordBytes = (record: SessionStreamRecord): number =>
  Buffer.byteLength(JSON.stringify(record), "utf8");

export const uniqueBySequence = (
  records: readonly SessionStreamRecord[],
): SessionStreamRecord[] =>
  [
    ...new Map(records.map((record) => [record.sequence, record])).values(),
  ].sort((left, right) => left.sequence - right.sequence);

export type HubContext = {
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

export const removeIdle = (context: HubContext, entry: Entry): void => {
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

export const markDirty = (context: HubContext, entry: Entry): void => {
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

export const publishPending = (context: HubContext) =>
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

export const takeDurableBatch = (context: HubContext) => {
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
export const dropOverflowingPending = (context: HubContext) =>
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
