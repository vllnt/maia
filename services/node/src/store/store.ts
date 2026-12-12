import { Context, Data, type Effect, type Option } from "effect";

/** One coordination record: a value under a namespace and key. */
export type RecordKey = {
  readonly key: string;
  readonly namespace: string;
};

/** A stored record. Revision 1 is the first write; an absent record is revision 0. */
export type StoredRecord = RecordKey & {
  readonly revision: bigint;
  readonly value: string;
};

/**
 * A write lease. Each new holder gets a higher epoch than every holder
 * before it, so a write fenced on an old epoch fails after a takeover.
 */
export type Lease = {
  readonly epoch: bigint;
  /** When the lease lapses, epoch milliseconds. */
  readonly expiresAt: number;
  readonly holder: string;
  readonly name: string;
};

/** The record's revision was not the one the writer expected. */
export class RevisionConflict extends Data.TaggedError("RevisionConflict")<{
  readonly actual: bigint;
  readonly expected: bigint;
  readonly key: RecordKey;
}> {}

/** Another holder has the lease and it has not lapsed. */
export class LeaseHeld extends Data.TaggedError("LeaseHeld")<{
  readonly expiresAt: number;
  readonly holder: string;
  readonly lease: string;
}> {}

/** The lease moved to a newer epoch or lapsed before the fenced write committed. */
export class LeaseFenced extends Data.TaggedError("LeaseFenced")<{
  readonly epoch: bigint;
  readonly lease: string;
}> {}

/** A store migration would remove or change what an earlier one created. */
export class MigrationRefused extends Data.TaggedError("MigrationRefused")<{
  readonly message: string;
  readonly version: number;
}> {}

/** The backing database failed or holds data the store cannot read. */
export class StoreFailure extends Data.TaggedError("StoreFailure")<{
  readonly cause: unknown;
  readonly operation: string;
}> {}

/**
 * The operations of one transaction. Reads see the transaction's own writes.
 * Writes reach the database together when the body succeeds, or not at all.
 */
export type StoreTransaction = {
  /** Takes or renews a lease; a new holder gets the next epoch. */
  readonly acquireLease: (input: {
    readonly holder: string;
    readonly name: string;
    readonly ttlMilliseconds: number;
  }) => Effect.Effect<Lease, LeaseHeld | StoreFailure>;
  /**
   * Sets a record when its revision is still `expectedRevision` (0 for an
   * absent record) and returns it at the next revision.
   */
  readonly compareAndSet: (input: {
    readonly expectedRevision: bigint;
    readonly key: RecordKey;
    readonly value: string;
  }) => Effect.Effect<StoredRecord, RevisionConflict | StoreFailure>;
  /**
   * Fails the commit unless `epoch` is the lease's current,
   * unexpired epoch at commit time.
   */
  readonly fence: (input: {
    readonly epoch: bigint;
    readonly name: string;
  }) => Effect.Effect<void, LeaseFenced | StoreFailure>;
  /** The next value of the owner's sequence: 1, then 2, and never repeated. */
  readonly nextSequence: (owner: string) => Effect.Effect<bigint, StoreFailure>;
  readonly read: (
    key: RecordKey,
  ) => Effect.Effect<Option.Option<StoredRecord>, StoreFailure>;
};

/** The failures a commit can report after the body succeeded. */
export type CommitFailure = LeaseFenced | RevisionConflict | StoreFailure;

/**
 * The Node's coordination store. A transaction runs one writer at a time with
 * every other write to the same database; its body may yield, and the
 * database transaction opens once the body has finished. A body must not
 * start another store or database write, which would wait on itself.
 */
export class CoordinationStore extends Context.Service<
  CoordinationStore,
  {
    readonly transaction: <TValue, TError, TServices>(
      body: (
        transaction: StoreTransaction,
      ) => Effect.Effect<TValue, TError, TServices>,
    ) => Effect.Effect<TValue, CommitFailure | TError, TServices>;
  }
>()("@maiaos/node/store/CoordinationStore") {}
