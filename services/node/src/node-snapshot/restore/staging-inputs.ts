import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import type { NodeSnapshotRestoreConfirmParameters } from "@maiaos/protocol";
import { Effect } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  listSecretReferences,
  readDatabaseFile,
} from "../../storage/database/index.js";

/** A fresh receipt ID, kept in `pending.json` so the start records the receipt under it. */
export const newReceiptId = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  return `receipt_${(yield* Effect.orDie(random.uuidV4())).replaceAll("-", "")}`;
}).pipe(Effect.provide(NodeCrypto.layer));

export type StageInput = {
  readonly actorId: string;
  readonly parameters: NodeSnapshotRestoreConfirmParameters;
  readonly requestDigest: string;
};

export const digestMismatch = (expected: string, actual: string) =>
  makeNodeRuntimeError(
    "storage_corrupt",
    `digest_mismatch: the confirmation names the snapshot ${expected}, but the file now holds ${actual}. Preview the restore again.`,
  );

export const secretsOf = (staged: string) =>
  readDatabaseFile(staged, listSecretReferences).pipe(
    Effect.mapError((error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The staged snapshot could not be read.",
      ),
    ),
  );
