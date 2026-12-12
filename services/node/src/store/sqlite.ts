import {
  Clock,
  DateTime,
  Effect,
  Layer,
  Option,
  Schema,
  type Semaphore,
} from "effect";

import type { StoreConnection } from "../storage/transaction/index.js";

import {
  applyStoreMigrations,
  coordinationStoreMigrations,
} from "./sqlite-migrations.js";
import {
  type CommitFailure,
  CoordinationStore,
  type Lease,
  LeaseFenced,
  LeaseHeld,
  MigrationRefused,
  type RecordKey,
  RevisionConflict,
  type StoredRecord,
  StoreFailure,
  type StoreTransaction,
} from "./store.js";

/**
 * The Node's one SQLite connection and the lock every write on it takes. The
 * store borrows both: it never opens a connection of its own, so no second
 * handle waits on the first one's write lock.
 */
export type SqliteStoreConnection = {
  readonly database: StoreConnection;
  readonly writeLock: Semaphore.Semaphore;
};

const recordRowSchema = Schema.Struct({
  revision: Schema.BigInt,
  value: Schema.String,
});
const decodeRecordRow = Schema.decodeUnknownSync(recordRowSchema);
const sequenceRowSchema = Schema.Struct({ value: Schema.BigInt });
const decodeSequenceRow = Schema.decodeUnknownSync(sequenceRowSchema);
const leaseRowSchema = Schema.Struct({
  epoch: Schema.BigInt,
  expiresAt: Schema.BigInt,
  holder: Schema.String,
});
const decodeLeaseRow = Schema.decodeUnknownSync(leaseRowSchema);

const changed = (result: { readonly changes: bigint | number }): boolean =>
  Number(result.changes) === 1;

const recordId = ({ key, namespace }: RecordKey): string =>
  JSON.stringify([namespace, key]);

type Fence = { readonly epoch: bigint; readonly name: string };

/** A staged record write; `from` is the revision the database must still hold. */
type StagedRecord = { readonly from: bigint; readonly record: StoredRecord };
type StagedSequence = { readonly from: bigint; readonly value: bigint };
type StagedLease = { readonly from: bigint; readonly lease: Lease };

/** What a transaction body wrote. Nothing reaches SQLite until the commit. */
type Stage = {
  /** Every fence the body took; two on one lease both have to hold. */
  readonly fences: Fence[];
  readonly leases: Map<string, StagedLease>;
  readonly records: Map<string, StagedRecord>;
  readonly sequences: Map<string, StagedSequence>;
};

const emptyStage = (): Stage => ({
  fences: [],
  leases: new Map(),
  records: new Map(),
  sequences: new Map(),
});

const isEmpty = (stage: Stage): boolean =>
  stage.fences.length +
    stage.leases.size +
    stage.records.size +
    stage.sequences.size ===
  0;

const readRecord = (
  database: StoreConnection,
  key: RecordKey,
): Option.Option<StoredRecord> => {
  const row = database
    .prepare(
      "SELECT revision, value FROM coordination_records WHERE namespace = ? AND key = ?",
    )
    .get(key.namespace, key.key);
  return row === undefined
    ? Option.none()
    : Option.some({ ...key, ...decodeRecordRow(row) });
};

const readSequence = (database: StoreConnection, owner: string): bigint => {
  const row = database
    .prepare("SELECT value FROM coordination_sequences WHERE owner = ?")
    .get(owner);
  return row === undefined ? 0n : decodeSequenceRow(row).value;
};

const readLease = (
  database: StoreConnection,
  name: string,
): Option.Option<Lease> => {
  const row = database
    .prepare(
      "SELECT holder, epoch, expires_at_ms AS expiresAt FROM coordination_leases WHERE name = ?",
    )
    .get(name);
  if (row === undefined) return Option.none();
  const decoded = decodeLeaseRow(row);
  return Option.some({
    epoch: decoded.epoch,
    expiresAt: Number(decoded.expiresAt),
    holder: decoded.holder,
    name,
  });
};

const attempt = <TValue>(operation: string, run: () => TValue) =>
  Effect.try({
    catch: (cause) => new StoreFailure({ cause, operation }),
    try: run,
  });

const currentRecord = (
  database: StoreConnection,
  stage: Stage,
  key: RecordKey,
): Option.Option<StoredRecord> => {
  const staged = stage.records.get(recordId(key));
  return staged === undefined
    ? readRecord(database, key)
    : Option.some(staged.record);
};

const currentLease = (
  database: StoreConnection,
  stage: Stage,
  name: string,
): Option.Option<Lease> => {
  const staged = stage.leases.get(name);
  return staged === undefined
    ? readLease(database, name)
    : Option.some(staged.lease);
};

/** The lease a request at `now` leaves behind, or the holder that keeps it. */
const nextLease = (
  current: Option.Option<Lease>,
  input: Lease,
  now: number,
): Lease | LeaseHeld => {
  if (Option.isNone(current)) return input;
  const lease = current.value;
  if (lease.expiresAt <= now) return { ...input, epoch: lease.epoch + 1n };
  if (lease.holder === input.holder) return { ...input, epoch: lease.epoch };
  return new LeaseHeld({
    expiresAt: lease.expiresAt,
    holder: lease.holder,
    lease: lease.name,
  });
};

/** One open transaction: the connection it reads and the writes it staged. */
type Staging = { readonly database: StoreConnection; readonly stage: Stage };

const revisionOf = (record: Option.Option<StoredRecord>): bigint =>
  Option.match(record, { onNone: () => 0n, onSome: (value) => value.revision });

/** A lease lasts a positive whole number of milliseconds. */
const requireDuration = (ttlMilliseconds: number) =>
  Number.isSafeInteger(ttlMilliseconds) && ttlMilliseconds > 0
    ? Effect.void
    : Effect.fail(
        new StoreFailure({
          cause: "A lease lasts a positive whole number of milliseconds.",
          operation: "lease.acquire",
        }),
      );

const acquireLease =
  ({ database, stage }: Staging): StoreTransaction["acquireLease"] =>
  (input) =>
    Effect.gen(function* () {
      yield* requireDuration(input.ttlMilliseconds);
      const now = yield* Clock.currentTimeMillis;
      const current = yield* attempt("lease.read", () =>
        currentLease(database, stage, input.name),
      );
      const next = nextLease(
        current,
        {
          epoch: 1n,
          expiresAt: now + input.ttlMilliseconds,
          holder: input.holder,
          name: input.name,
        },
        now,
      );
      if (next instanceof LeaseHeld) return yield* next;
      const from = Option.match(current, {
        onNone: () => 0n,
        onSome: (lease) => lease.epoch,
      });
      stage.leases.set(input.name, {
        from: stage.leases.get(input.name)?.from ?? from,
        lease: next,
      });
      return next;
    });

const compareAndSet =
  ({ database, stage }: Staging): StoreTransaction["compareAndSet"] =>
  (input) =>
    Effect.gen(function* () {
      const actual = revisionOf(
        yield* attempt("record.read", () =>
          currentRecord(database, stage, input.key),
        ),
      );
      if (actual !== input.expectedRevision)
        return yield* new RevisionConflict({
          actual,
          expected: input.expectedRevision,
          key: input.key,
        });
      const id = recordId(input.key);
      const record = {
        ...input.key,
        revision: actual + 1n,
        value: input.value,
      };
      stage.records.set(id, {
        from: stage.records.get(id)?.from ?? actual,
        record,
      });
      return record;
    });

const fence =
  ({ database, stage }: Staging): StoreTransaction["fence"] =>
  (input) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const live = Option.filter(
        yield* attempt("lease.read", () =>
          currentLease(database, stage, input.name),
        ),
        (lease) => lease.epoch === input.epoch && lease.expiresAt > now,
      );
      if (Option.isNone(live))
        return yield* new LeaseFenced({
          epoch: input.epoch,
          lease: input.name,
        });
      stage.fences.push(input);
    });

const nextSequence =
  ({ database, stage }: Staging): StoreTransaction["nextSequence"] =>
  (owner) =>
    attempt("sequence.next", () => {
      const staged = stage.sequences.get(owner);
      const from = staged?.from ?? readSequence(database, owner);
      const value = (staged?.value ?? from) + 1n;
      stage.sequences.set(owner, { from, value });
      return value;
    });

const makeTransaction = (staging: Staging): StoreTransaction => ({
  acquireLease: acquireLease(staging),
  compareAndSet: compareAndSet(staging),
  fence: fence(staging),
  nextSequence: nextSequence(staging),
  read: (key) =>
    attempt("record.read", () =>
      currentRecord(staging.database, staging.stage, key),
    ),
});

/** A staged write found the database moved under it, which the write lock rules out. */
const bypassed = (operation: string): StoreFailure =>
  new StoreFailure({
    cause: "The row changed outside the store's write lock.",
    operation,
  });

const writeLease = (
  database: StoreConnection,
  { from, lease }: StagedLease,
) => {
  const result =
    from === 0n
      ? database
          .prepare(
            `INSERT INTO coordination_leases(name, holder, epoch, expires_at_ms)
           VALUES (?, ?, ?, ?) ON CONFLICT(name) DO NOTHING`,
          )
          .run(lease.name, lease.holder, lease.epoch, lease.expiresAt)
      : database
          .prepare(
            `UPDATE coordination_leases SET holder = ?, epoch = ?, expires_at_ms = ?
           WHERE name = ? AND epoch = ?`,
          )
          .run(lease.holder, lease.epoch, lease.expiresAt, lease.name, from);
  if (!changed(result)) throw bypassed("lease.write");
};

const checkFence = (
  database: StoreConnection,
  { epoch, name }: Fence,
  now: number,
) => {
  const current = readLease(database, name);
  if (
    Option.isNone(current) ||
    current.value.epoch !== epoch ||
    current.value.expiresAt <= now
  )
    throw new LeaseFenced({ epoch, lease: name });
};

const writeRecord = (
  database: StoreConnection,
  { from, record }: StagedRecord,
) => {
  const { key, namespace, revision, value } = record;
  const result =
    from === 0n
      ? database
          .prepare(
            `INSERT INTO coordination_records(namespace, key, revision, value)
           VALUES (?, ?, ?, ?) ON CONFLICT(namespace, key) DO NOTHING`,
          )
          .run(namespace, key, revision, value)
      : database
          .prepare(
            `UPDATE coordination_records SET revision = ?, value = ?
           WHERE namespace = ? AND key = ? AND revision = ?`,
          )
          .run(revision, value, namespace, key, from);
  if (changed(result)) return;
  throw new RevisionConflict({
    actual: revisionOf(readRecord(database, record)),
    expected: from,
    key: record,
  });
};

const writeSequence = (
  database: StoreConnection,
  owner: string,
  { from, value }: StagedSequence,
) => {
  const result =
    from === 0n
      ? database
          .prepare(
            "INSERT INTO coordination_sequences(owner, value) VALUES (?, ?) ON CONFLICT(owner) DO NOTHING",
          )
          .run(owner, value)
      : database
          .prepare(
            "UPDATE coordination_sequences SET value = ? WHERE owner = ? AND value = ?",
          )
          .run(value, owner, from);
  if (!changed(result)) throw bypassed("sequence.write");
};

const isCommitRefusal = (
  error: unknown,
): error is LeaseFenced | RevisionConflict | StoreFailure =>
  error instanceof LeaseFenced ||
  error instanceof RevisionConflict ||
  error instanceof StoreFailure;

/**
 * Writes the stage in one synchronous `BEGIN IMMEDIATE` … `COMMIT`. Leases go
 * first so a fence on a lease taken in the same transaction sees it; a fence
 * checks the epoch and expiry at `now`, the commit time.
 */
const commit = (
  database: StoreConnection,
  stage: Stage,
  now: number,
): Effect.Effect<void, CommitFailure> =>
  Effect.try({
    catch: (error) =>
      isCommitRefusal(error)
        ? error
        : new StoreFailure({ cause: error, operation: "commit" }),
    try: () => {
      database.inImmediateTransaction(() => {
        stage.leases.forEach((staged) => {
          writeLease(database, staged);
        });
        stage.fences.forEach((staged) => {
          checkFence(database, staged, now);
        });
        stage.records.forEach((staged) => {
          writeRecord(database, staged);
        });
        stage.sequences.forEach((staged, owner) => {
          writeSequence(database, owner, staged);
        });
      });
    },
  });

const transactionOn =
  (connection: SqliteStoreConnection) =>
  <TValue, TError, TServices>(
    body: (
      transaction: StoreTransaction,
    ) => Effect.Effect<TValue, TError, TServices>,
  ): Effect.Effect<TValue, CommitFailure | TError, TServices> =>
    connection.writeLock.withPermit(
      Effect.gen(function* () {
        const stage = emptyStage();
        const value = yield* body(
          makeTransaction({ database: connection.database, stage }),
        );
        if (isEmpty(stage)) return value;
        const now = yield* Clock.currentTimeMillis;
        yield* commit(connection.database, stage, now);
        return value;
      }),
    );

const migrate = (connection: SqliteStoreConnection) =>
  Effect.gen(function* () {
    const appliedAt = DateTime.formatIso(yield* DateTime.now);
    yield* connection.writeLock.withPermit(
      Effect.try({
        catch: (error) =>
          error instanceof MigrationRefused
            ? error
            : new StoreFailure({ cause: error, operation: "migrate" }),
        try: () => {
          applyStoreMigrations(
            connection.database,
            coordinationStoreMigrations,
            appliedAt,
          );
        },
      }),
    );
  });

/**
 * The coordination store on the Node's SQLite connection. Building the layer
 * applies the store's pending migrations under the write lock.
 */
export const sqliteCoordinationStoreLayer = (
  connection: SqliteStoreConnection,
): Layer.Layer<CoordinationStore, MigrationRefused | StoreFailure> =>
  Layer.effect(
    CoordinationStore,
    Effect.as(migrate(connection), { transaction: transactionOn(connection) }),
  );
