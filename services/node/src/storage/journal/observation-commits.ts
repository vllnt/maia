import type { DatabaseSync } from "node:sqlite";

import { Deferred, Effect, Exit, Metric, Queue, Ref, Scope } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

const APPENDED_FUNCTION = "maia_observation_appended";
const APPENDED_TRIGGER = "maia_observation_appended";

/**
 * Wakes observation readers after SQLite commits the journal rows they read.
 * It carries no records: SQLite stays the source of truth, and a woken reader
 * re-reads its page from its own cursor. One wake can cover a burst of commits.
 */
export type ObservationCommitSignal = {
  /**
   * Completes once a `domain_events` append commits after `generation`.
   * Completes at once when that already happened.
   */
  readonly awaitAfter: (generation: number) => Effect.Effect<void>;
  /**
   * The current commit generation. Read it before reading the journal: a
   * commit the read misses then always completes `awaitAfter`.
   */
  readonly generation: Effect.Effect<number>;
};

type Generation = {
  readonly committed: Deferred.Deferred<true>;
  readonly value: number;
};

// The callback runs inside the SQLite statement, so it must neither throw (that
// would fail the writer's insert) nor run Effect code. An Effect Queue wakes
// its taker on a later scheduler turn, after the writer's synchronous
// transaction has returned.
const createAppendTrigger = (
  database: DatabaseSync,
  appended: Queue.Queue<true>,
): void => {
  database.function(
    APPENDED_FUNCTION,
    { deterministic: false, directOnly: true, varargs: false },
    // The trigger discards this result; SQLite needs a SQL value.
    () => (Queue.offerUnsafe(appended, true) ? 1 : 0),
  );
  // A TEMP trigger lives on this connection, needs no migration, and fires
  // for every insert, whichever code path writes the journal.
  database.exec(
    `CREATE TEMP TRIGGER ${APPENDED_TRIGGER}
     AFTER INSERT ON main.domain_events
     BEGIN SELECT ${APPENDED_FUNCTION}(); END`,
  );
};

const installAppendTrigger = (
  database: DatabaseSync,
  appended: Queue.Queue<true>,
): Effect.Effect<void, NodeRuntimeError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.try({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "storage_failed",
          "The Maia observation commit signal could not be installed.",
        ),
      try: () => {
        createAppendTrigger(database, appended);
      },
    }),
    () =>
      Effect.try(() => {
        if (database.isOpen) {
          database.exec(`DROP TRIGGER IF EXISTS temp.${APPENDED_TRIGGER}`);
        }
      }).pipe(Effect.ignore),
  );

const WAKE_OUTCOMES = [
  "published",
  "skipped_closed",
  "skipped_open_transaction",
] as const;

const recordWake = (outcome: (typeof WAKE_OUTCOMES)[number]) =>
  // Create the descriptor within the current Effect metric registry.
  Metric.update(
    Metric.frequency("maia_node_observation_commit_wakes_total", {
      preregisteredWords: WAKE_OUTCOMES,
    }),
    outcome,
  );

const advance = (current: Ref.Ref<Generation>) =>
  Effect.gen(function* () {
    const next = yield* Deferred.make<true>();
    const previous = yield* Ref.getAndUpdate(current, (generation) => ({
      committed: next,
      value: generation.value + 1,
    }));
    yield* recordWake("published");
    yield* Deferred.succeed(previous.committed, true);
  });

// An open transaction here spans a yield. Waking a reader would show it
// uncommitted rows on this connection, so the heartbeat re-read covers it. A
// closed connection has nothing to read, and isTransaction would throw.
const wakeAfterCommit = (
  database: DatabaseSync,
  current: Ref.Ref<Generation>,
) =>
  Effect.suspend(() => {
    if (!database.isOpen) return recordWake("skipped_closed");
    return database.isTransaction
      ? recordWake("skipped_open_transaction")
      : advance(current);
  });

// One pump turns appends into wakes, after the appending transaction returned.
const pumpWakes = (
  database: DatabaseSync,
  appended: Queue.Queue<true>,
  current: Ref.Ref<Generation>,
) =>
  Queue.take(appended).pipe(
    Effect.andThen(wakeAfterCommit(database, current)),
    Effect.forever,
  );

/**
 * Installs the commit signal on the Node's journal connection for the scope's
 * lifetime. Every append on this connection signals, so no writer can forget.
 * Appends from another connection do not; readers still re-read at each
 * heartbeat.
 */
export const makeObservationCommitSignal = Effect.fn("ObservationCommits.make")(
  function* (
    database: DatabaseSync,
  ): Effect.fn.Return<ObservationCommitSignal, NodeRuntimeError, Scope.Scope> {
    // Capacity one coalesces a burst of appends into one wake.
    const appended = yield* Queue.sliding<true>(1);
    const current = yield* Ref.make<Generation>({
      committed: yield* Deferred.make<true>(),
      value: 0,
    });
    yield* installAppendTrigger(database, appended);
    yield* pumpWakes(database, appended, current).pipe(Effect.forkScoped);
    return {
      awaitAfter: (generation) =>
        Ref.get(current).pipe(
          Effect.flatMap((latest) =>
            latest.value > generation
              ? Effect.void
              : Deferred.await(latest.committed).pipe(Effect.asVoid),
          ),
        ),
      generation: Ref.get(current).pipe(Effect.map((latest) => latest.value)),
    };
  },
);

/** The signal and the scope that owns it, for an owner without a Scope. */
export type ObservationCommitResource = {
  /** Interrupts the pump and drops the trigger. */
  readonly close: Effect.Effect<void>;
  readonly signal: ObservationCommitSignal;
};

/**
 * Installs the signal in its own scope. The Node database resource closes it
 * before the connection, so no reader wakes on a closing journal.
 */
export const acquireObservationCommits = Effect.fn(
  "ObservationCommits.acquire",
)(function* (
  database: DatabaseSync,
): Effect.fn.Return<ObservationCommitResource, NodeRuntimeError> {
  const scope = yield* Scope.make();
  const signal = yield* makeObservationCommitSignal(database).pipe(
    Scope.provide(scope),
    Effect.onError(() => Scope.close(scope, Exit.void)),
  );
  return { close: Scope.close(scope, Exit.void), signal };
});
