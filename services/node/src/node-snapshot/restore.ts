import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import {
  type NodeSnapshotManifest,
  type NodeSnapshotRestoreConfirmParameters,
  type NodeSnapshotRestoreConfirmResult,
  nodeSnapshotRestoreConfirmResultSchema,
} from "@maiaos/protocol";
import { DateTime, Effect, FileSystem, Option, Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { canonicalJson, hash } from "../canonical-json/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { previewProofBinding } from "../session/preview-proof/index.js";
import {
  copyPayload,
  listSecretReferences,
  type NodeDatabaseResource,
  type PendingRestore,
  readDatabaseFile,
  readPendingRestore,
  RESTORE_METHOD,
  stagedRestorePath,
  writePendingRestore,
} from "../storage/database/index.js";

import { readSnapshotHead, requirePayload } from "./file.js";

/**
 * How long a restore preview's confirmation stays valid, so a person has
 * time to read the preview before they confirm it.
 */
const PREVIEW_TTL_MS = 300_000;

export type RestoreDatabase = Pick<
  NodeDatabaseResource,
  "findCommand" | "health" | "previewProofs" | "snapshot"
>;

type Bound = {
  readonly actorId: string;
  readonly commandId: string;
  readonly digest: string;
  readonly path: string;
  readonly revision: string;
};

/**
 * The preview's input digest binds the actor, the command, the snapshot
 * path, the payload's digest, the revision of this Node's restore stream and
 * its schema version; the proof adds the expiry.
 */
const inputDigestOf = (database: RestoreDatabase, input: Bound) =>
  hash(
    canonicalJson({
      ...input,
      method: RESTORE_METHOD,
      schemaVersion: database.health().schemaVersion,
    }),
  );

/**
 * The digest a receipt keeps of the request: the actor, the command, the
 * snapshot and its path. A retry of the command after a fresh preview
 * replays; the same command with another snapshot conflicts.
 */
const requestDigestOf = (
  actorId: string,
  { commandId, digest, path }: NodeSnapshotRestoreConfirmParameters,
) =>
  hash(
    canonicalJson({ actorId, commandId, digest, method: RESTORE_METHOD, path }),
  );

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

/** The input digest, the expiry five minutes from now and the proof this Node seals over both. */
const sealed = (database: RestoreDatabase, bound: Bound) =>
  Effect.map(DateTime.now, (now) => {
    const inputDigest = inputDigestOf(database, bound);
    const validUntil = DateTime.formatIso(
      DateTime.add(now, { milliseconds: PREVIEW_TTL_MS }),
    );
    const binding = previewProofBinding(inputDigest, validUntil);
    return {
      inputDigest,
      proof: database.previewProofs.seal(binding),
      validUntil,
    };
  });

/**
 * What a restore preview adds to REC-1a's: the live Sessions that block a
 * restore and the confirmation it repeats, valid for five minutes.
 */
export const previewRestore = (
  database: RestoreDatabase,
  input: Omit<Bound, "digest" | "revision"> & {
    readonly manifest: NodeSnapshotManifest;
  },
) =>
  Effect.gen(function* () {
    const { restore } = database.snapshot;
    const { actorId, commandId, manifest, path } = input;
    const { digest } = manifest.payload;
    const revision = yield* restore.revision;
    return {
      ...(yield* sealed(database, {
        actorId,
        commandId,
        digest,
        path,
        revision,
      })),
      commandId,
      digest,
      liveSessions: yield* restore.liveSessions,
      revision,
    };
  });

const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);

const invalidReceipt = () =>
  makeNodeRuntimeError(
    "storage_corrupt",
    "The recorded restore receipt is invalid.",
  );

/** The applied result a restore receipt recorded, replayed. */
const appliedResult = (
  resultJson: string,
): Effect.Effect<NodeSnapshotRestoreConfirmResult, NodeRuntimeError> =>
  decodeJson(resultJson).pipe(
    Effect.mapError(invalidReceipt),
    Effect.flatMap((value) => {
      const decoded = nodeSnapshotRestoreConfirmResultSchema.safeParse(value);
      return decoded.success
        ? Effect.succeed({ ...decoded.data, replayed: true })
        : Effect.fail(invalidReceipt());
    }),
  );

type Identity = {
  readonly actorId: string;
  readonly commandId: string;
  readonly requestDigest: string;
};

/** A staged restore of the same command replays; of the same command with other input, conflicts. */
const replayStaged = (pending: PendingRestore, identity: Identity) =>
  pending.actorId === identity.actorId &&
  pending.requestDigest === identity.requestDigest
    ? Effect.succeed({ ...pending.result, replayed: true })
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
    const pending = yield* readPendingRestore(
      database.snapshot.restore.databasePath,
    );
    if (
      Option.isSome(pending) &&
      pending.value.commandId === identity.commandId
    )
      return yield* replayStaged(pending.value, identity);
    const prior = yield* database.findCommand({
      ...identity,
      method: RESTORE_METHOD,
    });
    if (prior !== undefined) return yield* appliedResult(prior.resultJson);
    if (Option.isSome(pending))
      return yield* Effect.fail(
        conflict(
          `A restore of ${pending.value.result.digest} is already staged; start the Node to apply it before you confirm another.`,
        ),
      );
    return;
  });

/** Refuses a confirmation this Node's preview did not seal, an expired one or one a newer restore voids. */
const requireFresh = (
  database: RestoreDatabase,
  actorId: string,
  parameters: NodeSnapshotRestoreConfirmParameters,
) =>
  Effect.gen(function* () {
    const inputDigest = inputDigestOf(database, {
      actorId,
      commandId: parameters.commandId,
      digest: parameters.digest,
      path: parameters.path,
      revision: parameters.revision,
    });
    if (
      parameters.inputDigest !== inputDigest ||
      !database.previewProofs.matches(
        previewProofBinding(inputDigest, parameters.validUntil),
        parameters.proof,
      ) ||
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

/** A fresh receipt ID, kept in `pending.json` so the start records the receipt under it. */
const newReceiptId = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  return `receipt_${(yield* Effect.orDie(random.uuidV4())).replaceAll("-", "")}`;
}).pipe(Effect.provide(NodeCrypto.layer));

type StageInput = {
  readonly actorId: string;
  readonly parameters: NodeSnapshotRestoreConfirmParameters;
  readonly requestDigest: string;
};

const digestMismatch = (expected: string, actual: string) =>
  makeNodeRuntimeError(
    "storage_corrupt",
    `digest_mismatch: the confirmation names the snapshot ${expected}, but the file now holds ${actual}. Preview the restore again.`,
  );

const secretsOf = (staged: string) =>
  readDatabaseFile(staged, listSecretReferences).pipe(
    Effect.mapError((error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The staged snapshot could not be read.",
      ),
    ),
  );

/**
 * Reads the manifest again, copies the payload to `staged` while hashing
 * it and checks the copy against the manifest, then refuses when a Session
 * went live meanwhile. It answers the payload and the secret references the
 * copy names.
 */
const copyChecked = (
  database: RestoreDatabase,
  staged: string,
  { digest, path }: NodeSnapshotRestoreConfirmParameters,
) =>
  Effect.gen(function* () {
    const { manifest, offset } = yield* readSnapshotHead(path);
    if (manifest.payload.digest !== digest)
      return yield* Effect.fail(
        digestMismatch(digest, manifest.payload.digest),
      );
    yield* requireReadable(manifest, database.health().schemaVersion);
    const actual = yield* copyPayload({ offset, source: path, target: staged });
    yield* requirePayload({ manifest, offset: 0 }, { actual, path: staged });
    const secretsToReEnter = yield* secretsOf(staged);
    yield* requireNoLiveSession(database);
    return { payload: manifest.payload, secretsToReEnter };
  });

/** Stages a checked copy and writes `pending.json`, which holds the staged result. */
const writeStaged = (
  database: RestoreDatabase,
  staged: string,
  { actorId, parameters, requestDigest }: StageInput,
) =>
  Effect.gen(function* () {
    const { payload, secretsToReEnter } = yield* copyChecked(
      database,
      staged,
      parameters,
    );
    const result: NodeSnapshotRestoreConfirmResult = {
      digest: payload.digest,
      method: RESTORE_METHOD,
      path: parameters.path,
      receiptId: yield* newReceiptId,
      replayed: false,
      secretsToReEnter,
      state: "staged",
    };
    yield* writePendingRestore(database.snapshot.restore.databasePath, {
      actorId,
      bytes: payload.bytes,
      commandId: parameters.commandId,
      requestDigest,
      result,
      stagedAt: yield* nowIso,
    });
    return result;
  });

/**
 * Stages this command's copy. The lock and the replay check mean no
 * `pending.json` names it yet, so an earlier attempt's copy goes first; a
 * failure removes the copy unless `pending.json` already names it.
 */
const stage = (database: RestoreDatabase, input: StageInput) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const { databasePath } = database.snapshot.restore;
    const { commandId } = input.parameters;
    const staged = stagedRestorePath(databasePath, commandId);
    yield* fileSystem.remove(staged, { force: true }).pipe(Effect.ignore);
    const dropUnlessCommitted = readPendingRestore(databasePath).pipe(
      Effect.flatMap((pending) =>
        Option.exists(pending, (found) => found.commandId === commandId)
          ? Effect.void
          : fileSystem.remove(staged, { force: true }),
      ),
      Effect.ignore,
    );
    return yield* writeStaged(database, staged, input).pipe(
      Effect.onError(() => dropUnlessCommitted),
    );
  });

/**
 * Confirms a restore, one at a time on this Node, refusing at the first
 * check that fails and naming it: a replay of the same command answers first
 * and writes nothing; then the proof and expiry (`stale`), live Sessions
 * (`live_session`), the file's digest (`digest_mismatch`) and its schema
 * (`storage_incompatible`). A confirmation that passes stages a checked copy,
 * which the Node swaps in at its next start; this Node keeps serving its
 * current database until then.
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
  database.snapshot.restore.lock.withPermit(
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
      return yield* stage(database, { actorId, parameters, requestDigest });
    }),
  );
