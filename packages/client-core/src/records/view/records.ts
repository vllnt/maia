import { Duration, Effect, Exit, Option, Ref, Schedule } from "effect";

import {
  type CollectionView,
  makeCollectionView,
  type NodeChanges,
} from "../../presentation/index.js";

import {
  applyRead,
  type ReloadReason,
  removeRead,
  settle,
  type Snapshot,
} from "./held.js";
import { readSnapshot, type RecordsKind } from "./kind.js";
import { RecordsApi, type RecordsService } from "./service.js";
import { type RecordsState, toState } from "./state.js";
import { followChanges } from "./watch.js";

const READ_CONCURRENCY = 4;
const SETTLE_POLL = Duration.millis(100);

/** One records view: its state, explicit reads and the live follow of the Node. */
export type RecordsView<TRecord> = {
  /** Reads the list once, for the first state. */
  readonly load: Effect.Effect<void>;
  readonly read: Effect.Effect<RecordsState<TRecord>>;
  /** Reads the whole list again under a new generation. */
  readonly refresh: Effect.Effect<void>;
  /**
   * Reads the whole list again once any read in flight settles, and recovers
   * from a failed read. A `reason` marks the new snapshot `reloaded` with it;
   * a reload with no reason is a quiet reread and sets no notice.
   */
  readonly reload: (reason?: ReloadReason) => Effect.Effect<void>;
  /**
   * Reads these records by id with `show` and applies each read when its
   * revision exceeds the held one; a record the Node no longer holds leaves
   * the view. Yields `false` when a read failed.
   */
  readonly reread: (ids: readonly string[]) => Effect.Effect<boolean>;
  /**
   * Keeps the view current from the Node's committed changes until
   * interruption: it rereads the records a change names and reloads the list
   * on a resync, a change that names no record, a lost subscription or a new
   * Node instance.
   */
  readonly watch: Effect.Effect<void, never, NodeChanges>;
};

type Collection<TRecord> = CollectionView<
  Snapshot<TRecord>,
  { readonly generation: number },
  never
>;

type Parts<TRecord> = {
  readonly api: RecordsService;
  readonly kind: RecordsKind<TRecord>;
  /** The count of reads the view issued. */
  readonly order: Ref.Ref<number>;
  /** The reason the next list read reports as its reload. */
  readonly pending: Ref.Ref<Option.Option<ReloadReason>>;
};

type Shown<TRecord> = {
  readonly id: string;
  readonly seq: number;
  readonly shown: Option.Option<TRecord>;
};

const nextSeq = (order: Ref.Ref<number>) =>
  Ref.updateAndGet(order, (value) => value + 1);

/**
 * The list read of the collection. A read that fails or loses its place hands
 * its reload reason to the next read.
 */
const readList = <TRecord>({ api, kind, order, pending }: Parts<TRecord>) =>
  Effect.gen(function* () {
    const reload = yield* Ref.getAndSet(pending, Option.none());
    const seq = yield* nextSeq(order);
    const snapshot = yield* readSnapshot({ api, kind, seq }).pipe(
      Effect.onExit((exit) =>
        Exit.isSuccess(exit)
          ? Effect.void
          : Ref.update(pending, (now) => (Option.isSome(now) ? now : reload)),
      ),
    );
    return Option.isSome(reload)
      ? { ...snapshot, reload: reload.value }
      : snapshot;
  });

/** The page after a `show`: the record joins or replaces its row, or leaves. */
const withShown = <TRecord>(
  page: Snapshot<TRecord>,
  kind: RecordsKind<TRecord>,
  { id, seq, shown }: Shown<TRecord>,
): Snapshot<TRecord> => {
  if (Option.isNone(shown)) return removeRead(page, id, seq);
  const record = shown.value;
  return kind.inScope(record)
    ? applyRead(
        page,
        { id, record, revision: kind.revision(record), seq },
        { carry: kind.carry },
      )
    : page;
};

const rereadOne = <TRecord>(
  { api, kind, order }: Parts<TRecord>,
  collection: Collection<TRecord>,
  id: string,
) =>
  Effect.gen(function* () {
    const seq = yield* nextSeq(order);
    const shown = yield* kind.show(api, id);
    yield* collection.patch((page) =>
      withShown(page, kind, { id, seq, shown }),
    );
    return true;
  }).pipe(Effect.catch(() => Effect.succeed(false)));

/** The collection's state once no read runs; it polls while a read runs. */
const settled = <TRecord>(collection: Collection<TRecord>) =>
  collection.read.pipe(
    Effect.repeat({
      schedule: Schedule.spaced(SETTLE_POLL),
      until: (state) => state.status !== "loading",
    }),
  );

/**
 * Reads the whole list again, once any read in flight settles. A list that
 * failed to read keeps its fault state on screen until the new read settles,
 * so a timed reload never flashes `loading`.
 */
const reloader =
  <TRecord>({ pending }: Parts<TRecord>, collection: Collection<TRecord>) =>
  (reason?: ReloadReason) =>
    Effect.gen(function* () {
      if (reason !== undefined) yield* Ref.set(pending, Option.some(reason));
      const state = yield* settled(collection);
      yield* state.status === "ready"
        ? collection.refresh
        : collection.loadQuietly;
      yield* settled(collection);
    });

const viewOf = <TRecord>(
  parts: Parts<TRecord>,
  collection: Collection<TRecord>,
): RecordsView<TRecord> => {
  const reread = (ids: readonly string[]) =>
    Effect.forEach(ids, (id) => rereadOne(parts, collection, id), {
      concurrency: READ_CONCURRENCY,
    }).pipe(Effect.map((results) => results.every(Boolean)));
  const reload = reloader(parts, collection);
  return {
    load: collection.load(),
    read: Effect.map(collection.read, toState),
    refresh: collection.refresh,
    reload,
    reread,
    watch: followChanges({
      aggregateType: parts.kind.aggregateType,
      instance: parts.api.instance,
      known: Effect.map(settled(collection), ({ page }) =>
        Option.fromUndefinedOr(page),
      ),
      reload,
      reread,
    }),
  };
};

/**
 * One view of a record type, held as a bounded snapshot that follows the
 * Node's committed changes. It reuses the collection view's generation, so the
 * view drops a list read that a newer read replaced, and it never lets an
 * older revision of a record replace a newer one.
 */
export const makeRecordsView = <TRecord>(
  kind: RecordsKind<TRecord>,
  emit: (state: RecordsState<TRecord>) => void,
) =>
  Effect.gen(function* () {
    const parts: Parts<TRecord> = {
      api: yield* RecordsApi,
      kind,
      order: yield* Ref.make(0),
      pending: yield* Ref.make(Option.none<ReloadReason>()),
    };
    // The identifier is constant, so the collection view's error type cannot occur.
    const collection = yield* makeCollectionView<
      Snapshot<TRecord>,
      { readonly generation: number },
      never
    >(
      {
        identifier: Effect.succeed("records"),
        merge: (fresh, current) =>
          settle(current, fresh, { carry: kind.carry }),
        read: () => readList(parts),
        selected: () => Option.none(),
      },
      (state) => {
        emit(toState(state));
      },
    ).pipe(Effect.orDie);
    return viewOf(parts, collection);
  });
