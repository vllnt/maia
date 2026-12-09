import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import {
  type NodeSnapshotRestoreConfirmResult,
  nodeSnapshotRestoreConfirmResultSchema,
  SECRET_AGGREGATE_TYPE,
} from "@maiaos/protocol";
import { Effect, FileSystem, Option, Schema, Stream } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  gatewayKeyRef,
  githubKeyRef,
  namedSecretRef,
  type SecretRef,
  triggerSecretRef,
} from "../../secret-store/index.js";
import {
  commitCommandWithReceiptMutation,
  getAggregateRevision,
} from "../journal/index.js";

import { readDatabaseFile } from "./inspect.js";

/**
 * A confirmed restore waits in a folder beside the database: the checked copy
 * `staged-<command>.sqlite` and `pending.json`, which names it. The next start
 * moves the database, its `-wal` and its `-shm` into `replaced-<stamp>/`,
 * renames the copy into place and opens it. Every step is a rename on the same
 * file system, so a start that dies part way leaves either set whole, and the
 * next start puts the moved files back before it tries again.
 */
export const RESTORE_FOLDER = "snapshot-restore";
const PENDING = "pending.json";
const DATABASE_SET = ["", "-wal", "-shm"] as const;
const CHUNK_BYTES = 1024 * 1024;

/** The method whose receipt a restore records, in the database it restored. */
export const RESTORE_METHOD = "node.snapshot.restore.confirm";
/** The stream of restores, whose revision a restore preview binds. */
export const RESTORE_STREAM = {
  aggregateId: "snapshot-restore",
  aggregateType: "node",
} as const;

export const restoreFolderOf = (databasePath: string): string =>
  join(dirname(databasePath), RESTORE_FOLDER);

/** The staged copy of a command's restore; one command never shares another's copy. */
export const stagedRestorePath = (
  databasePath: string,
  commandId: string,
): string => join(restoreFolderOf(databasePath), `staged-${commandId}.sqlite`);

const stampOf = (at: string) => at.replaceAll(/[-:.]/gu, "");

const failed =
  (message: string) =>
  (error: unknown): NodeRuntimeError =>
    asNodeRuntimeError(error, "storage_failed", message);

/** The size and SHA-256 digest of a file's bytes. */
export type PayloadDigest = {
  readonly bytes: number;
  readonly digest: string;
};

const digestStream = <TError, TServices>(
  stream: Stream.Stream<Uint8Array, TError, TServices>,
): Effect.Effect<PayloadDigest, TError, TServices> =>
  stream.pipe(
    Stream.runFold(
      () => ({ bytes: 0, hash: createHash("sha256") }),
      (state, chunk) => {
        state.hash.update(chunk);
        return { bytes: state.bytes + chunk.length, hash: state.hash };
      },
    ),
    Effect.map(({ bytes, hash }) => ({
      bytes,
      digest: `sha256:${hash.digest("hex")}`,
    })),
  );

/** The size and SHA-256 digest of a file from `offset` to its end. */
export const digestFile = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  offset: number,
): Effect.Effect<PayloadDigest, NodeRuntimeError> =>
  digestStream(
    fileSystem.stream(path, { chunkSize: CHUNK_BYTES, offset }),
  ).pipe(Effect.mapError(failed("The snapshot file could not be read.")));

/**
 * What a confirmed restore leaves for the next start: who confirmed which
 * command, the payload's bytes, the request digest a retry repeats and the
 * staged result the confirmation answered. It never holds a secret value.
 */
const pendingRestoreSchema = Schema.Struct({
  actorId: Schema.String,
  bytes: Schema.Int,
  commandId: Schema.String,
  requestDigest: Schema.String,
  result: Schema.Unknown,
  stagedAt: Schema.String,
});
export type PendingRestore = Omit<
  typeof pendingRestoreSchema.Type,
  "result"
> & { readonly result: NodeSnapshotRestoreConfirmResult };
const decodePending = Schema.decodeUnknownEffect(
  Schema.fromJsonString(pendingRestoreSchema),
);

/** A pending restore whose result is a staged confirmation of the same command. */
const pendingOf = (
  decoded: typeof pendingRestoreSchema.Type,
): Option.Option<PendingRestore> => {
  const result = nodeSnapshotRestoreConfirmResultSchema.safeParse(
    decoded.result,
  );
  return result.success && result.data.state === "staged"
    ? Option.some({ ...decoded, result: result.data })
    : Option.none();
};

/** The pending restore of the database at `databasePath`, if one waits. */
export const readPendingRestore = (
  databasePath: string,
): Effect.Effect<
  Option.Option<PendingRestore>,
  NodeRuntimeError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = join(restoreFolderOf(databasePath), PENDING);
    const exists = yield* fileSystem
      .exists(path)
      .pipe(Effect.mapError(failed("The pending restore could not be read.")));
    if (!exists) return Option.none();
    const text = yield* fileSystem
      .readFileString(path)
      .pipe(Effect.mapError(failed("The pending restore could not be read.")));
    const decoded = yield* decodePending(text).pipe(Effect.option);
    const pending = Option.flatMap(decoded, pendingOf);
    if (Option.isSome(pending)) return pending;
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        `${path} is not a pending snapshot restore. Move it aside to start the Node on its current database.`,
      ),
    );
  });

/** Flushes a folder's entries, so a rename in it survives a power loss. */
const syncFolder = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.scoped(
    Effect.flatMap(fileSystem.open(path, { flag: "r" }), (file) => file.sync),
  );

type PayloadCopy = {
  readonly offset: number;
  readonly source: string;
  readonly target: string;
};

/** Streams the payload into a new private file, hashing each chunk it writes, and flushes it. */
const writeHashed = (fileSystem: FileSystem.FileSystem, input: PayloadCopy) =>
  Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fileSystem.open(input.target, {
        flag: "wx",
        mode: 0o600,
      });
      const copied = yield* digestStream(
        fileSystem
          .stream(input.source, {
            chunkSize: CHUNK_BYTES,
            offset: input.offset,
          })
          .pipe(Stream.tap((chunk) => file.writeAll(chunk))),
      );
      yield* file.sync;
      return copied;
    }),
  );

/**
 * Copies the bytes of `source` from `offset` into `target`, a new private
 * file, hashing them on the way in one read, and flushes it. The caller
 * checks the answered digest.
 */
export const copyPayload = (
  input: PayloadCopy,
): Effect.Effect<PayloadDigest, NodeRuntimeError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.makeDirectory(dirname(input.target), {
      mode: 0o700,
      recursive: true,
    });
    return yield* writeHashed(fileSystem, input);
  }).pipe(
    Effect.mapError(
      failed("The snapshot could not be copied for the restore."),
    ),
  );

/**
 * Writes `pending.json` for a staged copy, unless a restore already waits:
 * it flushes a private temporary file, links it into place, which fails when
 * the name exists, then flushes the folder.
 */
export const writePendingRestore = (
  databasePath: string,
  pending: PendingRestore,
): Effect.Effect<void, NodeRuntimeError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const folder = restoreFolderOf(databasePath);
    const temporary = join(folder, `pending.${pending.commandId}.tmp`);
    yield* fileSystem.remove(temporary, { force: true });
    yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fileSystem.open(temporary, {
          flag: "wx",
          mode: 0o600,
        });
        yield* file.writeAll(new TextEncoder().encode(JSON.stringify(pending)));
        yield* file.sync;
      }),
    );
    yield* fileSystem
      .link(temporary, join(folder, PENDING))
      .pipe(Effect.ensuring(fileSystem.remove(temporary).pipe(Effect.ignore)));
    yield* syncFolder(fileSystem, folder);
  }).pipe(
    Effect.mapError(
      failed("The restore could not be staged: pending.json was not written."),
    ),
  );

const restoreFailure = (step: string, error: NodeRuntimeError) =>
  makeNodeRuntimeError(
    error.code,
    `The snapshot restore stopped at ${step}; the Node keeps its previous database. ${error.message}`,
  );

const sessionIdRows = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ sessionId: Schema.String })),
);

const hasTable = (database: DatabaseSync, name: string) =>
  database
    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get(name) !== undefined;

/**
 * Sessions that are neither stopped nor failed: a restore never replaces
 * them. An empty database file, which a first start can leave, has none.
 */
export const listLiveSessions = (database: DatabaseSync): readonly string[] =>
  hasTable(database, "sessions")
    ? sessionIdRows(
        database
          .prepare(
            "SELECT session_id AS sessionId FROM sessions WHERE state NOT IN ('stopped', 'failed') ORDER BY sequence",
          )
          .all(),
      ).map(({ sessionId }) => sessionId)
    : [];

const column = (database: DatabaseSync, sql: string, ...values: string[]) =>
  Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ id: Schema.String })))(
    database.prepare(sql).all(...values),
  ).map(({ id }) => id);

/** A secret a restored Node names, in the scopes a restore result lists. */
export type ListedSecret =
  NodeSnapshotRestoreConfirmResult["secretsToReEnter"][number];

const listed = (ref: SecretRef): readonly ListedSecret[] =>
  ref.scope === "store"
    ? []
    : [{ id: ref.id, name: ref.name, scope: ref.scope }];

const referencesOf = (
  database: DatabaseSync,
  source: {
    readonly reference: (id: string) => SecretRef;
    readonly sql: string;
    readonly table: string;
    readonly values?: readonly string[];
  },
): readonly ListedSecret[] =>
  hasTable(database, source.table)
    ? column(database, source.sql, ...(source.values ?? [])).flatMap((id) =>
        listed(source.reference(id)),
      )
    : [];

/**
 * The secrets a database names but never holds: each named secret a person
 * set, each gateway key the store holds (not one an environment variable
 * names), each active GitHub App key and each active trigger's signing
 * secret. Their values stay in the store of the Node that made them.
 */
export const listSecretReferences = (
  database: DatabaseSync,
): readonly ListedSecret[] => [
  ...referencesOf(database, {
    reference: namedSecretRef,
    sql: "SELECT DISTINCT target_id AS id FROM command_receipts WHERE method = 'secret.set.confirm' AND target_type = ? ORDER BY target_id",
    table: "command_receipts",
    values: [SECRET_AGGREGATE_TYPE],
  }),
  ...referencesOf(database, {
    reference: gatewayKeyRef,
    sql: "SELECT connection_id AS id FROM connection_gateways WHERE key_env IS NULL ORDER BY connection_id",
    table: "connection_gateways",
  }),
  ...referencesOf(database, {
    reference: githubKeyRef,
    sql: "SELECT connection_id AS id FROM github_connections WHERE state = 'active' ORDER BY connection_id",
    table: "github_connections",
  }),
  ...referencesOf(database, {
    reference: triggerSecretRef,
    sql: "SELECT trigger_id AS id FROM routine_triggers WHERE state = 'active' ORDER BY sequence",
    table: "routine_triggers",
  }),
];

const moveSet = (fileSystem: FileSystem.FileSystem, from: string, to: string) =>
  Effect.forEach(
    DATABASE_SET,
    (suffix) =>
      Effect.flatMap(fileSystem.exists(`${from}${suffix}`), (exists) =>
        exists
          ? fileSystem.rename(`${from}${suffix}`, `${to}${suffix}`)
          : Effect.void,
      ),
    { discard: true },
  );

/** Where a pending restore moves the database it replaces. */
const replacedFolderOf = (databasePath: string, pending: PendingRestore) =>
  join(restoreFolderOf(databasePath), `replaced-${stampOf(pending.stagedAt)}`);

/** A restore whose copy is in place, for the open to finish or undo. */
export type AppliedRestore = {
  readonly pending: PendingRestore;
  readonly replaced: string;
};

const step = <TValue, TServices>(
  name: string,
  effect: Effect.Effect<TValue, unknown, TServices>,
) =>
  effect.pipe(
    Effect.mapError((error) =>
      restoreFailure(
        name,
        asNodeRuntimeError(error, "storage_failed", "A file step failed."),
      ),
    ),
  );

/** Removes a replaced folder that holds nothing, after its set went back. */
const removeIfEmpty = (fileSystem: FileSystem.FileSystem, folder: string) =>
  fileSystem.readDirectory(folder).pipe(
    Effect.flatMap((entries) =>
      entries.length === 0
        ? fileSystem.remove(folder, { recursive: true })
        : Effect.void,
    ),
    Effect.ignore,
  );

/** Puts a moved database set back, before a retry or after a refusal. */
const putBack = (
  fileSystem: FileSystem.FileSystem,
  databasePath: string,
  replaced: string,
) =>
  Effect.flatMap(fileSystem.exists(replaced), (exists) =>
    exists
      ? moveSet(
          fileSystem,
          join(replaced, basename(databasePath)),
          databasePath,
        )
      : Effect.void,
  );

const markFailed = (
  fileSystem: FileSystem.FileSystem,
  databasePath: string,
  at: string,
) => {
  const folder = restoreFolderOf(databasePath);
  return fileSystem.rename(
    join(folder, PENDING),
    join(folder, `failed-${stampOf(at)}.json`),
  );
};

/** Refuses a staged copy whose digest or size differs from the confirmed one. */
const verifyStaged = (
  fileSystem: FileSystem.FileSystem,
  staged: string,
  pending: PendingRestore,
) =>
  Effect.gen(function* () {
    const copy = yield* step("verify", digestFile(fileSystem, staged, 0));
    const { digest } = pending.result;
    if (copy.digest !== digest || copy.bytes !== pending.bytes)
      return yield* Effect.fail(
        restoreFailure(
          "verify",
          makeNodeRuntimeError(
            "storage_corrupt",
            `The staged copy hashes to ${copy.digest} over ${String(copy.bytes)} bytes, not the ${digest} over ${String(pending.bytes)} bytes the restore confirmed.`,
          ),
        ),
      );
  });

/** Refuses when a Session on the current database became live after the confirmation. */
const requireNoneLive = (
  fileSystem: FileSystem.FileSystem,
  databasePath: string,
) =>
  Effect.gen(function* () {
    const live = (yield* step("verify", fileSystem.exists(databasePath)))
      ? yield* step(
          "live-session",
          readDatabaseFile(databasePath, listLiveSessions),
        )
      : [];
    if (live.length > 0)
      return yield* Effect.fail(
        restoreFailure(
          "live-session",
          makeNodeRuntimeError(
            "storage_conflict",
            `Sessions became live after the confirmation: ${live.join(", ")}. Stop them, then confirm the restore again.`,
          ),
        ),
      );
  });

/** Moves the database set into `replaced`, then renames the staged copy into place. */
const moveAndSwap = (
  fileSystem: FileSystem.FileSystem,
  databasePath: string,
  input: { readonly replaced: string; readonly staged: string },
) =>
  Effect.andThen(
    step(
      "move",
      Effect.gen(function* () {
        yield* fileSystem.makeDirectory(input.replaced, {
          mode: 0o700,
          recursive: true,
        });
        yield* moveSet(
          fileSystem,
          databasePath,
          join(input.replaced, basename(databasePath)),
        );
        yield* syncFolder(fileSystem, input.replaced);
      }),
    ),
    step(
      "swap",
      Effect.andThen(
        fileSystem.rename(input.staged, databasePath),
        syncFolder(fileSystem, dirname(databasePath)),
      ),
    ),
  );

const swapIn = (
  fileSystem: FileSystem.FileSystem,
  databasePath: string,
  input: { readonly pending: PendingRestore; readonly replaced: string },
) =>
  Effect.gen(function* () {
    const staged = stagedRestorePath(databasePath, input.pending.commandId);
    yield* verifyStaged(fileSystem, staged, input.pending);
    yield* requireNoneLive(fileSystem, databasePath);
    yield* moveAndSwap(fileSystem, databasePath, {
      replaced: input.replaced,
      staged,
    });
  });

/**
 * A restore with no staged copy left: an earlier start swapped it in when
 * it made the replaced folder and a database sits in place, so the open
 * finishes it. The folder is empty when no database stood before. Anything
 * else fails closed.
 */
const finishedEarlier = (
  fileSystem: FileSystem.FileSystem,
  databasePath: string,
  applied: AppliedRestore,
) =>
  Effect.gen(function* () {
    const swapped = yield* step("verify", fileSystem.exists(applied.replaced));
    const present = yield* step("verify", fileSystem.exists(databasePath));
    if (swapped && present) return applied;
    return yield* Effect.fail(
      restoreFailure(
        "verify",
        makeNodeRuntimeError(
          "storage_corrupt",
          `The restore of ${applied.pending.result.digest} has no staged copy and no database in place. Move ${join(restoreFolderOf(databasePath), PENDING)} aside to start the Node.`,
        ),
      ),
    );
  });

/** After a refusal: the previous set back in place, `pending.json` marked failed, the copy gone. */
const abandon = (
  fileSystem: FileSystem.FileSystem,
  databasePath: string,
  input: {
    readonly now: string;
    readonly replaced: string;
    readonly staged: string;
  },
) =>
  putBack(fileSystem, databasePath, input.replaced).pipe(
    Effect.andThen(removeIfEmpty(fileSystem, input.replaced)),
    Effect.andThen(markFailed(fileSystem, databasePath, input.now)),
    Effect.andThen(fileSystem.remove(input.staged, { force: true })),
    Effect.ignore,
  );

/**
 * Runs before the database opens. With no pending restore it does nothing.
 * Otherwise it puts back any set an earlier start moved, checks the staged
 * copy's digest, refuses when a Session on the current database became live,
 * moves the database set aside and renames the copy into place. When the
 * copy is already in place, an earlier start got that far and the open
 * finishes it. A refusal or a failure puts the previous set back and renames
 * `pending.json` to `failed-<stamp>.json`, so the next start opens the
 * previous database; a crash leaves `pending.json` for the next start.
 */
export const applyPendingRestore = (
  databasePath: string,
  now: string,
): Effect.Effect<
  AppliedRestore | undefined,
  NodeRuntimeError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const found = yield* readPendingRestore(databasePath);
    if (Option.isNone(found)) return;
    const pending = found.value;
    const replaced = replacedFolderOf(databasePath, pending);
    const staged = stagedRestorePath(databasePath, pending.commandId);
    if (!(yield* step("verify", fileSystem.exists(staged))))
      return yield* finishedEarlier(fileSystem, databasePath, {
        pending,
        replaced,
      });
    yield* step("move", putBack(fileSystem, databasePath, replaced));
    yield* swapIn(fileSystem, databasePath, { pending, replaced }).pipe(
      Effect.tapError(() =>
        abandon(fileSystem, databasePath, { now, replaced, staged }),
      ),
    );
    return { pending, replaced };
  });

/**
 * Undoes a restore whose database failed to open, migrate or record it: the
 * restored set goes back to the staged name, the previous set back into
 * place, `pending.json` becomes `failed-<stamp>.json`, and the staged copy
 * and an empty replaced folder go. When the undo fails too, the error names the folder that holds the
 * previous database.
 */
export const undoAppliedRestore = (
  databasePath: string,
  applied: AppliedRestore,
  now: string,
): Effect.Effect<void, NodeRuntimeError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const staged = stagedRestorePath(databasePath, applied.pending.commandId);
    yield* fileSystem.rename(databasePath, staged);
    yield* Effect.forEach(
      ["-wal", "-shm"],
      (suffix) =>
        fileSystem.remove(`${databasePath}${suffix}`, { force: true }),
      { discard: true },
    );
    yield* putBack(fileSystem, databasePath, applied.replaced);
    yield* removeIfEmpty(fileSystem, applied.replaced);
    yield* markFailed(fileSystem, databasePath, now);
    yield* fileSystem.remove(staged, { force: true });
  }).pipe(
    Effect.mapError((error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        `The restore could not be undone. The previous database is in ${applied.replaced}; move it back to ${databasePath} before you start the Node.`,
      ),
    ),
  );

/** Removes `pending.json` once the restored database recorded its receipt. */
export const clearPendingRestore = (
  databasePath: string,
): Effect.Effect<void, NodeRuntimeError, FileSystem.FileSystem> =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
    fileSystem.remove(join(restoreFolderOf(databasePath), PENDING), {
      force: true,
    }),
  ).pipe(Effect.mapError(failed("pending.json could not be removed.")));

/**
 * When the restore records and how it stops a Session, given by the database
 * owner so this module stays out of the Session storage graph.
 */
export type RestoreRecording = {
  readonly recordedAt: string;
  readonly stopSessions: (
    database: DatabaseSync,
    input: {
      readonly commandId: string;
      readonly sessionIds: readonly string[];
    },
    recordedAt: string,
  ) => void;
};

/**
 * The command a restore receipt records, on the restore stream. Its result
 * is the applied confirmation result, which a retry replays.
 */
const restoreCommand = (
  { pending, replaced }: AppliedRestore,
  expectedRevision: bigint,
) => ({
  ...RESTORE_STREAM,
  actorId: pending.actorId,
  commandId: pending.commandId,
  eventPayloadJson: JSON.stringify({ digest: pending.result.digest }),
  eventType: "node.snapshot.restored",
  expectedRevision,
  method: RESTORE_METHOD,
  requestDigest: pending.requestDigest,
  resultJson: JSON.stringify({
    ...pending.result,
    replaced,
    replayed: false,
    state: "applied",
  } satisfies NodeSnapshotRestoreConfirmResult),
  targetId: RESTORE_STREAM.aggregateId,
  targetType: RESTORE_STREAM.aggregateType,
});

/**
 * Records the restore in the database it restored, in one transaction: the
 * receipt the confirmation minted, then a stop for every Session the
 * snapshot left live, so this start resumes no turn and launches no runtime.
 * A retry finds the receipt and changes nothing.
 */
export const recordAppliedRestore = (
  database: DatabaseSync,
  applied: AppliedRestore,
  { recordedAt, stopSessions }: RestoreRecording,
): void => {
  const stoppedSessions = listLiveSessions(database);
  const { commandId, result } = applied.pending;
  commitCommandWithReceiptMutation({
    database,
    input: restoreCommand(
      applied,
      BigInt(getAggregateRevision(database, RESTORE_STREAM) ?? "0"),
    ),
    mutateAfterReceipt: () => {
      stopSessions(
        database,
        { commandId, sessionIds: stoppedSessions },
        recordedAt,
      );
    },
    receiptId: result.receiptId,
    recordedAt,
  });
};
