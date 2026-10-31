import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type ConnectionGrantSetPreviewResult,
  connectionGrantSetPreviewResultSchema,
  type ConnectionPoolSetPreviewResult,
  connectionPoolSetPreviewResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

export type AccessPreview =
  ConnectionGrantSetPreviewResult | ConnectionPoolSetPreviewResult;

/** Matches the existing short-lived hold and voice confirmation proofs. */
const previewTtlMs = 30_000;
const maximumPreviews = 256;

export const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export const digestOf = (binding: unknown): string =>
  `sha256:${sha256(JSON.stringify(binding))}`;

export const accessConflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

export const staleProof = () =>
  accessConflict(
    "The confirmation no longer matches its preview; preview the change again.",
  );

/** Who issued the proof, when, and for how long; the proof goes to the caller alone. */
export const issued = (context: { actorId: string; now: string }) => ({
  actorId: context.actorId,
  expiresAt: new Date(Date.parse(context.now) + previewTtlMs).toISOString(),
  issuedAt: context.now,
  proof: randomBytes(32).toString("base64url"),
});

export const withinWindow = (
  now: string,
  preview: { readonly expiresAt: string; readonly issuedAt: string },
): boolean => now >= preview.issuedAt && now < preview.expiresAt;

export const inImmediateTransaction = <TValue>(
  database: DatabaseSync,
  body: () => TValue,
): TValue => {
  database.exec("BEGIN IMMEDIATE");
  try {
    const value = body();
    database.exec("COMMIT");
    return value;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

const storedRowSchema = Schema.Struct({ previewJson: Schema.String });
const storedValueSchema = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown),
);
const pendingRowSchema = Schema.Struct({
  previewJson: Schema.String,
  proofDigest: Schema.String,
});
const pendingValueSchema = Schema.fromJsonString(
  Schema.Struct({
    actorId: Schema.String,
    expiresAt: Schema.String,
    inputDigest: Schema.String,
    issuedAt: Schema.String,
    method: Schema.String,
  }),
);

const insertPreview = (database: DatabaseSync, value: AccessPreview): void => {
  const { proof, ...stored } = value;
  database
    .prepare(
      "INSERT INTO connection_access_previews(proof_digest, preview_json, expires_at) VALUES (?, ?, ?)",
    )
    .run(sha256(proof), JSON.stringify(stored), value.expiresAt);
};

/** The open preview that holds a command ID, if one does. */
const findPendingPreview = (database: DatabaseSync, commandId: string) => {
  const row = database
    .prepare(
      `SELECT proof_digest AS proofDigest, preview_json AS previewJson
       FROM connection_access_previews
       WHERE json_extract(preview_json, '$.commandId') = ?`,
    )
    .get(commandId);
  if (row === undefined) return;
  const { previewJson, proofDigest } =
    Schema.decodeUnknownSync(pendingRowSchema)(row);
  return {
    ...Schema.decodeUnknownSync(pendingValueSchema)(previewJson),
    proofDigest,
  };
};

/**
 * An identical retry from the same actor gets a fresh proof for the original
 * window and retires the earlier proof, so a retry never adds a row or extends
 * the expiry. Storage holds digests, so the first proof cannot come back.
 * Until the preview ends, the command ID belongs to that one request.
 */
const replayPendingPreview = <TPreview extends AccessPreview>(
  database: DatabaseSync,
  value: TPreview,
  pending: NonNullable<ReturnType<typeof findPendingPreview>>,
): TPreview => {
  if (
    pending.actorId !== value.actorId ||
    pending.method !== value.method ||
    pending.inputDigest !== value.inputDigest
  )
    throw accessConflict(
      "The command ID holds a pending preview of a different request; use a new command ID.",
    );
  const replayed = {
    ...value,
    expiresAt: pending.expiresAt,
    issuedAt: pending.issuedAt,
  };
  database
    .prepare("DELETE FROM connection_access_previews WHERE proof_digest = ?")
    .run(pending.proofDigest);
  insertPreview(database, replayed);
  return replayed;
};

/**
 * Keeps a preview open and returns what the caller holds. Expired previews go
 * first; the bound covers every actor's open previews. A command ID that holds
 * a pending preview replays it or fails, and never takes a second row.
 */
export const retainPreview = <TPreview extends AccessPreview>(
  database: DatabaseSync,
  value: TPreview,
): TPreview => {
  database
    .prepare("DELETE FROM connection_access_previews WHERE expires_at <= ?")
    .run(value.issuedAt);
  const pending = findPendingPreview(database, value.commandId);
  if (pending !== undefined)
    return replayPendingPreview(database, value, pending);
  if (
    database
      .prepare("SELECT 1 FROM connection_access_previews LIMIT ?")
      .all(maximumPreviews).length >= maximumPreviews ||
    database
      .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
      .get(value.commandId) !== undefined
  )
    throw accessConflict(
      "The command was used already, or too many previews are open.",
    );
  insertPreview(database, value);
  return value;
};

/** Reads the stored preview a proof names; an unknown or reused proof fails closed. */
export const readPreview = (
  database: DatabaseSync,
  proof: string,
): AccessPreview => {
  const row = database
    .prepare(
      "SELECT preview_json AS previewJson FROM connection_access_previews WHERE proof_digest = ?",
    )
    .get(sha256(proof));
  if (row === undefined) throw staleProof();
  const stored = Schema.decodeUnknownSync(storedValueSchema)(
    Schema.decodeUnknownSync(storedRowSchema)(row).previewJson,
  );
  const value = { ...stored, proof };
  return stored.method === "connection.grant.set.preview"
    ? connectionGrantSetPreviewResultSchema.parse(value)
    : connectionPoolSetPreviewResultSchema.parse(value);
};

export const consumePreview = (database: DatabaseSync, proof: string): void => {
  const { changes } = database
    .prepare("DELETE FROM connection_access_previews WHERE proof_digest = ?")
    .run(sha256(proof));
  if (Number(changes) !== 1) throw staleProof();
};
