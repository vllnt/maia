import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import type {
  NodeSnapshotManifest,
  NodeSnapshotRestoreConfirmParameters,
  NodeSnapshotRestoreConfirmResult,
} from "@maiaos/protocol";
import { DateTime, Effect, FileSystem, Option, Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { canonicalJson, hash } from "../canonical-json/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  copyPayload,
  digestFile,
  listSecretReferences,
  type NodeDatabaseResource,
  type PendingRestore,
  readDatabaseFileWith,
  readPendingRestore,
  RESTORE_METHOD,
  restoreFolderOf,
  type RestoreReceiptResult,
  stagedRestorePath,
  writePendingRestore,
} from "../storage/database/index.js";

import { checkSnapshot } from "./file.js";

/**
 * How long a restore preview's confirmation stays valid. The confirmation
 * hashes the whole snapshot again, so a person has time to read the preview.
 */
const PREVIEW_TTL_MS = 300_000;

export type RestoreDatabase = Pick<NodeDatabaseResource, "health" | "snapshot">;

type Sealed = {
  readonly actorId: string;
  readonly commandId: string;
  readonly digest: string;
  readonly path: string;
  readonly revision: string;
  readonly schemaVersion: number;
  readonly validUntil: string;
};

/**
 * The input digest binds the actor, the command, the snapshot path, the
 * payload's digest, this Node's schema version and the revision of its
 * restore stream; the proof adds the expiry, keyed by this Node.
 */
const seal = (key: Uint8Array, input: Sealed) => {
  const inputDigest = hash(
    canonicalJson({
      actorId: input.actorId,
      commandId: input.commandId,
      digest: input.digest,
      method: RESTORE_METHOD,
      path: input.path,
      revision: input.revision,
      schemaVersion: input.schemaVersion,
    }),
  );
  const proof = createHmac("sha256", key)
    .update(`${inputDigest}\n${input.validUntil}`)
    .digest("base64url");
  return { inputDigest, proof };
};

/** The digest a receipt keeps of the whole confirmation, so a retry with other input conflicts. */
const requestDigestOf = (
  actorId: string,
  { commandId, ...input }: NodeSnapshotRestoreConfirmParameters,
) => hash(canonicalJson({ actorId, commandId, input, method: RESTORE_METHOD }));

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

/**
 * The secret references a snapshot names, read from a private copy of its
 * payload beside the database; a finalizer removes the copy.
 */
const snapshotSecrets = (
  database: RestoreDatabase,
  path: string,
  offset: number,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const target = join(
        restoreFolderOf(database.snapshot.restore.databasePath),
        `preview-${randomBytes(8).toString("hex")}.sqlite`,
      );
      yield* Effect.addFinalizer(() =>
        Effect.forEach(
          ["", "-wal", "-shm"],
          (suffix) => fileSystem.remove(`${target}${suffix}`, { force: true }),
          { discard: true },
        ).pipe(Effect.ignore),
      );
      yield* copyPayload({ offset, source: path, target });
      return yield* readDatabaseFileWith(target, listSecretReferences);
    }),
  );

type PreviewInput = {
  readonly actorId: string;
  readonly commandId?: string;
  readonly manifest: NodeSnapshotManifest;
  readonly offset: number;
  readonly path: string;
};

/** The confirmation a restore of `input` repeats, valid for five minutes. */
const confirmationOf = (
  database: RestoreDatabase,
  input: PreviewInput & { readonly commandId: string },
) =>
  Effect.gen(function* () {
    const { restore } = database.snapshot;
    const bound: Sealed = {
      actorId: input.actorId,
      commandId: input.commandId,
      digest: input.manifest.payload.digest,
      path: input.path,
      revision: yield* restore.revision,
      schemaVersion: database.health().schemaVersion,
      validUntil: DateTime.formatIso(
        DateTime.add(yield* DateTime.now, { milliseconds: PREVIEW_TTL_MS }),
      ),
    };
    const { commandId, digest, revision, validUntil } = bound;
    return {
      commandId,
      digest,
      ...seal(restore.proofKey, bound),
      revision,
      validUntil,
    };
  });

/**
 * What a restore preview adds to REC-1a's: the live Sessions that block a
 * restore, the secrets a person enters again after it and, when the caller
 * names a command, the confirmation that restore repeats.
 */
export const previewRestore = (
  database: RestoreDatabase,
  input: PreviewInput,
) =>
  Effect.gen(function* () {
    const liveSessions = yield* database.snapshot.restore.liveSessions;
    const secretsToReEnter = yield* snapshotSecrets(
      database,
      input.path,
      input.offset,
    );
    const { commandId } = input;
    if (commandId === undefined) return { liveSessions, secretsToReEnter };
    return {
      confirmation: yield* confirmationOf(database, { ...input, commandId }),
      liveSessions,
      secretsToReEnter,
    };
  });

const stagedResult = (
  pending: PendingRestore,
  replayed: boolean,
): NodeSnapshotRestoreConfirmResult => ({
  digest: pending.digest,
  method: RESTORE_METHOD,
  path: pending.path,
  receiptId: pending.receiptId,
  replayed,
  secretsToReEnter: pending.secretsToReEnter,
  state: "staged",
});

const receiptResultSchema = Schema.fromJsonString(
  Schema.Struct({
    digest: Schema.String,
    path: Schema.String,
    replaced: Schema.String,
    secretsToReEnter: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        scope: Schema.Literals(["connection", "named", "store", "trigger"]),
      }),
    ),
    stoppedSessions: Schema.Array(Schema.String),
  }),
);

const appliedResult = (
  receiptId: string,
  resultJson: string,
): Effect.Effect<NodeSnapshotRestoreConfirmResult, NodeRuntimeError> =>
  Schema.decodeUnknownEffect(receiptResultSchema)(resultJson).pipe(
    Effect.map(
      (result: RestoreReceiptResult): NodeSnapshotRestoreConfirmResult => ({
        digest: result.digest,
        method: RESTORE_METHOD,
        path: result.path,
        receiptId,
        replaced: result.replaced,
        replayed: true,
        secretsToReEnter: result.secretsToReEnter,
        state: "applied",
      }),
    ),
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "storage_corrupt",
        "The recorded restore receipt is invalid.",
      ),
    ),
  );

const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

type Identity = {
  readonly actorId: string;
  readonly commandId: string;
  readonly requestDigest: string;
};

/** A staged restore of the same command replays; of the same command with other input, conflicts. */
const replayStaged = (pending: PendingRestore, identity: Identity) =>
  pending.actorId === identity.actorId &&
  pending.requestDigest === identity.requestDigest
    ? Effect.succeed(stagedResult(pending, true))
    : Effect.fail(
        conflict(
          "The command identifier was already used for different input.",
        ),
      );

/**
 * A retry with the same command replays: before the next start from the
 * pending marker, after it from the receipt the restored database recorded.
 * Another command waits until the next start applies a staged restore.
 */
const replay = (database: RestoreDatabase, identity: Identity) =>
  Effect.gen(function* () {
    const { restore } = database.snapshot;
    const pending = yield* readPendingRestore(restore.databasePath);
    if (
      Option.isSome(pending) &&
      pending.value.commandId === identity.commandId
    )
      return yield* replayStaged(pending.value, identity);
    const prior = yield* restore.findReceipt({
      ...identity,
      method: RESTORE_METHOD,
    });
    if (prior !== undefined)
      return yield* appliedResult(prior.receiptId, prior.resultJson);
    if (Option.isSome(pending))
      return yield* Effect.fail(
        conflict(
          `A restore of ${pending.value.digest} is already staged; start the Node to apply it before you confirm another.`,
        ),
      );
    return;
  });

/** Whether the confirmation carries the input digest and proof this Node sealed for it. */
const sealedHere = (
  database: RestoreDatabase,
  actorId: string,
  parameters: NodeSnapshotRestoreConfirmParameters,
): boolean => {
  const { inputDigest, proof } = seal(database.snapshot.restore.proofKey, {
    actorId,
    commandId: parameters.commandId,
    digest: parameters.digest,
    path: parameters.path,
    revision: parameters.revision,
    schemaVersion: database.health().schemaVersion,
    validUntil: parameters.validUntil,
  });
  return (
    parameters.inputDigest === inputDigest &&
    parameters.proof.length === proof.length &&
    timingSafeEqual(Buffer.from(parameters.proof), Buffer.from(proof))
  );
};

const requireFresh = (
  database: RestoreDatabase,
  actorId: string,
  parameters: NodeSnapshotRestoreConfirmParameters,
) =>
  Effect.gen(function* () {
    if (
      !sealedHere(database, actorId, parameters) ||
      (yield* nowIso) >= parameters.validUntil ||
      parameters.revision !== (yield* database.snapshot.restore.revision)
    )
      return yield* Effect.fail(
        conflict(
          "stale: the restore confirmation no longer matches its preview, has expired or follows a newer restore; preview it again.",
        ),
      );
  });

const requireNoLiveSession = (database: RestoreDatabase) =>
  Effect.flatMap(database.snapshot.restore.liveSessions, (live) =>
    live.length === 0
      ? Effect.void
      : Effect.fail(
          conflict(
            `live_session: a restore replaces this Node's whole store, and these Sessions are live: ${live.join(", ")}. Stop them, then preview the restore again.`,
          ),
        ),
  );

const digestMismatch = (expected: string, actual: string) =>
  makeNodeRuntimeError(
    "storage_corrupt",
    `digest_mismatch: the confirmation names the snapshot ${expected}, but the file now holds ${actual}. Preview the restore again.`,
  );

/**
 * Refuses a snapshot whose schema is newer than the one this Node reads; the
 * next start migrates an older one.
 */
export const requireReadable = (
  manifest: NodeSnapshotManifest,
  schemaVersion: number,
): Effect.Effect<void, NodeRuntimeError> =>
  manifest.schemaVersion > schemaVersion
    ? Effect.fail(
        makeNodeRuntimeError(
          "storage_incompatible",
          `The snapshot with digest ${manifest.payload.digest} has schema version ${String(manifest.schemaVersion)}, newer than the ${String(schemaVersion)} this Node reads. Update this Node to ${manifest.nodeVersion} or later before you restore it.`,
        ),
      )
    : Effect.void;

/** Checks the file again and refuses a payload other than the previewed one or a schema this Node cannot read. */
const requireSnapshot = (
  database: RestoreDatabase,
  parameters: NodeSnapshotRestoreConfirmParameters,
) =>
  Effect.gen(function* () {
    const checked = yield* checkSnapshot(parameters.path);
    const { digest } = checked.manifest.payload;
    if (digest !== parameters.digest)
      return yield* Effect.fail(digestMismatch(parameters.digest, digest));
    yield* requireReadable(checked.manifest, database.health().schemaVersion);
    return checked;
  });

type StageInput = {
  readonly actorId: string;
  readonly checked: {
    readonly manifest: NodeSnapshotManifest;
    readonly offset: number;
  };
  readonly parameters: NodeSnapshotRestoreConfirmParameters;
  readonly requestDigest: string;
};

/** A fresh receipt ID, kept in `pending.json` so the start records the receipt under it. */
const newReceiptId = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  return `receipt_${(yield* Effect.orDie(random.uuidV4())).replaceAll("-", "")}`;
}).pipe(Effect.provide(NodeCrypto.layer));

/** Copies the payload to `staged` and refuses a copy whose digest or size differs. */
const copyVerified = (staged: string, input: StageInput) =>
  Effect.gen(function* () {
    const { payload } = input.checked.manifest;
    yield* copyPayload({
      offset: input.checked.offset,
      source: input.parameters.path,
      target: staged,
    });
    const copy = yield* digestFile(yield* FileSystem.FileSystem, staged, 0);
    if (copy.digest !== payload.digest || copy.bytes !== payload.bytes)
      return yield* Effect.fail(digestMismatch(payload.digest, copy.digest));
  });

/** Copies the payload to `staged`, hashes the copy and writes `pending.json`. */
const writeStaged = (
  database: RestoreDatabase,
  staged: string,
  input: StageInput,
) =>
  Effect.gen(function* () {
    const { payload } = input.checked.manifest;
    yield* copyVerified(staged, input);
    const secretsToReEnter = yield* readDatabaseFileWith(
      staged,
      listSecretReferences,
    );
    yield* requireNoLiveSession(database);
    const pending: PendingRestore = {
      actorId: input.actorId,
      bytes: payload.bytes,
      commandId: input.parameters.commandId,
      digest: payload.digest,
      path: input.parameters.path,
      receiptId: yield* newReceiptId,
      requestDigest: input.requestDigest,
      secretsToReEnter,
      stagedAt: yield* nowIso,
    };
    yield* writePendingRestore(database.snapshot.restore.databasePath, pending);
    return stagedResult(pending, false);
  });

/**
 * Copies the payload beside the database, hashes the copy, reads the secret
 * references it names and writes `pending.json`. Any failure removes the copy.
 */
const stage = (database: RestoreDatabase, input: StageInput) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const staged = stagedRestorePath(
      database.snapshot.restore.databasePath,
      input.checked.manifest.payload.digest,
    );
    const removeStaged = fileSystem
      .remove(staged, { force: true })
      .pipe(Effect.ignore);
    yield* removeStaged;
    return yield* writeStaged(database, staged, input).pipe(
      Effect.onError(() => removeStaged),
    );
  });

/**
 * Confirms a restore, refusing at the first check that fails and naming it:
 * a replay of the same command answers first and writes nothing; then the
 * proof and expiry (`stale`), live Sessions (`live_session`), the file's
 * digest (`digest_mismatch`) and its schema (`storage_incompatible`). A
 * confirmation that passes stages a checked copy, which the Node swaps in
 * at its next start; this Node keeps serving its current database until then.
 */
export const confirmRestore = (
  database: RestoreDatabase,
  actorId: string,
  parameters: NodeSnapshotRestoreConfirmParameters,
): Effect.Effect<
  NodeSnapshotRestoreConfirmResult,
  NodeRuntimeError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const requestDigest = requestDigestOf(actorId, parameters);
    const replayed = yield* replay(database, {
      actorId,
      commandId: parameters.commandId,
      requestDigest,
    });
    if (replayed !== undefined) return replayed;
    yield* requireFresh(database, actorId, parameters);
    yield* requireNoLiveSession(database);
    const checked = yield* requireSnapshot(database, parameters);
    return yield* stage(database, {
      actorId,
      checked,
      parameters,
      requestDigest,
    });
  });
