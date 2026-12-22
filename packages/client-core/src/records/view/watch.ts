import type { NodeChange } from "@maiaos/sdk";
import { Duration, Effect, Option, Schedule, Stream } from "effect";

import {
  NodeChanges,
  type PresentationError,
} from "../../presentation/index.js";

import { holdsRevision, type ReloadReason, type Snapshot } from "./held.js";

/** What the change feed needs of one records view. */
export type Follow<TRecord> = {
  /** The name the change feed gives records of the view's type. */
  readonly aggregateType: string;
  readonly instance: Effect.Effect<string, PresentationError>;
  /** The snapshot the view holds, once a list read in flight settles. */
  readonly known: Effect.Effect<Option.Option<Snapshot<TRecord>>>;
  /** Reads the whole list again and waits for the answer; `reason` names why. */
  readonly reload: (reason?: ReloadReason) => Effect.Effect<void>;
  /** Reads these records by id; yields `false` when any read failed. */
  readonly reread: (ids: readonly string[]) => Effect.Effect<boolean>;
};

const COALESCE_WITHIN = Duration.millis(150);
const MAX_TARGETED_READS = 64;
const RESUBSCRIBE_AFTER = Duration.seconds(2);
/** A failed subscription retries after 2 s, doubling to 30 s, as the cockpit's feed does. */
const RECONNECT_BACKOFF = Schedule.min([
  Schedule.exponential(Duration.seconds(2)),
  Schedule.spaced(Duration.seconds(30)),
]);

const touches = (type: string, batch: readonly NodeChange[]): boolean =>
  batch.some(
    (change) =>
      change.kind === "records" && change.aggregateTypes.includes(type),
  );

/** A resync, or a change of this type that names no record, says to read the list again. */
const needsReload = (type: string, batch: readonly NodeChange[]): boolean =>
  batch.some(
    (change) =>
      change.kind === "resync" ||
      (change.changed === undefined && change.aggregateTypes.includes(type)),
  );

/** The records of this type that a batch changed past the revisions the snapshot holds. */
const changedIds = <TRecord>(
  type: string,
  snapshot: Snapshot<TRecord>,
  batch: readonly NodeChange[],
): readonly string[] => [
  ...new Set(
    batch.flatMap((change) =>
      change.kind === "records"
        ? (change.changed ?? [])
            .filter(
              (aggregate) =>
                aggregate.type === type &&
                !holdsRevision(snapshot, aggregate.id, aggregate.revision),
            )
            .map((aggregate) => aggregate.id)
        : [],
    ),
  ),
];

/**
 * One coalesced batch. A resync, or a change that names no record, reloads the
 * list. Otherwise the view reads each changed record by id. A batch that names
 * more records than worth reading one by one, or a read that failed, reloads
 * the list, which either converges or says the Node cannot serve it. A view
 * that holds nothing reloads on the first change of its type.
 */
const applyBatch = <TRecord>(
  follow: Follow<TRecord>,
  batch: readonly NodeChange[],
) =>
  Effect.gen(function* () {
    const { aggregateType } = follow;
    if (needsReload(aggregateType, batch))
      return yield* follow.reload("resync");
    const known = yield* follow.known;
    if (Option.isNone(known))
      return yield* touches(aggregateType, batch)
        ? follow.reload("resync")
        : Effect.void;
    const ids = changedIds(aggregateType, known.value, batch);
    if (ids.length > MAX_TARGETED_READS) return yield* follow.reload("resync");
    if (ids.length > 0 && !(yield* follow.reread(ids)))
      yield* follow.reload("resync");
  });

/**
 * One subscription to the Node instance now answering. A view that holds
 * nothing, or holds another instance's snapshot, reads its list first. A
 * subscription that fails reads the list again before the next attempt.
 */
const subscription = <TRecord>(follow: Follow<TRecord>) =>
  Effect.gen(function* () {
    const changes = yield* NodeChanges;
    const instanceId = yield* follow.instance;
    const known = yield* follow.known;
    if (Option.isNone(known) || known.value.instanceId !== instanceId)
      yield* follow.reload();
    yield* changes.watch(instanceId).pipe(
      Stream.groupedWithin(512, COALESCE_WITHIN),
      Stream.runForEach((batch) => applyBatch(follow, batch)),
    );
  }).pipe(Effect.tapError(() => follow.reload("subscription-lost")));

/**
 * Keeps a records view current from the Node's committed changes until
 * interruption. Bursts coalesce into one batch. The follow retries a lost
 * subscription with backoff and resubscribes after two seconds when the stream
 * ends; each subscription reads the Node instance again, so the follow tracks
 * a restarted Node.
 */
export const followChanges = <TRecord>(follow: Follow<TRecord>) =>
  subscription(follow).pipe(
    Effect.retry(RECONNECT_BACKOFF),
    Effect.repeat(Schedule.spaced(RESUBSCRIBE_AFTER)),
    Effect.ignore,
  );
