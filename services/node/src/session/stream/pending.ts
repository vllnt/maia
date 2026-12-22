import type { SessionStreamRecord } from "@maiaos/protocol";
import { Effect, Metric, Queue } from "effect";

import {
  attachOverflows,
  durableDrops,
  type Entry,
  type HubContext,
  recordBytes,
  SessionAttachOverflow,
  type Subscriber,
} from "./context.js";
import {
  SESSION_ATTACH_QUEUE_BYTES,
  SESSION_ATTACH_QUEUE_RECORDS,
  SESSION_STREAM_DURABLE_BATCH_RECORDS,
  SESSION_STREAM_MAX_PENDING_DURABLE_BYTES,
  SESSION_STREAM_MAX_PENDING_DURABLE_RECORDS,
} from "./policy.js";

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
