import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

/** A person reads the plan, then confirms; the proof lives one minute. */
const PREVIEW_TTL_MS = 60_000;
/** Confirmed rows stay a day so a retried confirmation replays its result. */
const RETAIN_MS = 24 * 60 * 60 * 1000;
const MAXIMUM_OPEN_PREVIEWS = 64;

const hashOf = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

export const staleSetupConfirmation = () =>
  conflict(
    "The confirmation does not match a current setup preview of this exact command; run setup again.",
  );

export type IssuedSetupPreview = {
  readonly expiresAt: string;
  readonly issuedAt: string;
  readonly proof: string;
};

export type SetupBinding = {
  readonly actorId: string;
  readonly commandId: string;
  readonly inputDigest: string;
};

/** Drops expired open previews and day-old confirmed ones, then bounds what stays open. */
const requirePreviewRoom = (database: DatabaseSync, now: string): void => {
  database
    .prepare(
      `DELETE FROM connection_setup_previews
       WHERE (claimed_at IS NULL AND expires_at <= ?) OR expires_at <= ?`,
    )
    .run(now, new Date(Date.parse(now) - RETAIN_MS).toISOString());
  const open = database
    .prepare(
      "SELECT 1 FROM connection_setup_previews WHERE claimed_at IS NULL LIMIT ?",
    )
    .all(MAXIMUM_OPEN_PREVIEWS).length;
  if (open >= MAXIMUM_OPEN_PREVIEWS)
    throw conflict(
      "Too many setup previews are open; confirm one or wait a minute.",
    );
};

/** Stores the digest of a fresh proof; the proof itself goes to the caller alone. */
export const issueSetupPreview = (
  database: DatabaseSync,
  binding: SetupBinding,
  now: string,
): IssuedSetupPreview => {
  requirePreviewRoom(database, now);
  const proof = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.parse(now) + PREVIEW_TTL_MS).toISOString();
  database
    .prepare(
      `INSERT INTO connection_setup_previews(proof_digest, actor_id, command_id,
         input_digest, issued_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      hashOf(proof),
      binding.actorId,
      binding.commandId,
      binding.inputDigest,
      now,
      expiresAt,
    );
  return { expiresAt, issuedAt: now, proof };
};

const rowSchema = Schema.Struct({
  actorId: Schema.String,
  claimedAt: Schema.NullOr(Schema.String),
  commandId: Schema.String,
  expiresAt: Schema.String,
  inputDigest: Schema.String,
  issuedAt: Schema.String,
  resultJson: Schema.NullOr(Schema.String),
});

export type SetupPreviewState =
  | { readonly resultJson: string; readonly state: "confirmed" }
  | { readonly state: "claimed" };

const PREVIEW_SELECT = `SELECT actor_id AS actorId, command_id AS commandId,
    input_digest AS inputDigest, issued_at AS issuedAt,
    expires_at AS expiresAt, claimed_at AS claimedAt, result_json AS resultJson
  FROM connection_setup_previews WHERE proof_digest = ?`;

const claimedElsewhere = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "Another confirmation of this setup preview ran or is running; run setup again to see what it did.",
    true,
  );

/**
 * Claims the preview a proof names for one confirmation, when actor, command
 * and digest match and it has not expired. A confirmed one replays its result
 * at any time; Node refuses one another confirmation claimed, so two
 * never run the same plan.
 */
export const claimSetupPreview = (
  database: DatabaseSync,
  check: SetupBinding & { readonly proof: string },
  now: string,
): SetupPreviewState => {
  const row = database.prepare(PREVIEW_SELECT).get(hashOf(check.proof));
  if (row === undefined) throw staleSetupConfirmation();
  const preview = Schema.decodeUnknownSync(rowSchema)(row);
  if (
    preview.actorId !== check.actorId ||
    preview.commandId !== check.commandId ||
    preview.inputDigest !== check.inputDigest
  )
    throw staleSetupConfirmation();
  if (preview.resultJson !== null)
    return { resultJson: preview.resultJson, state: "confirmed" };
  if (preview.claimedAt !== null) throw claimedElsewhere();
  if (now < preview.issuedAt || now >= preview.expiresAt)
    throw staleSetupConfirmation();
  database
    .prepare(
      "UPDATE connection_setup_previews SET claimed_at = ? WHERE proof_digest = ?",
    )
    .run(now, hashOf(check.proof));
  return { state: "claimed" };
};

/** Keeps the confirmed result with its proof; a second record fails closed. */
export const recordSetupResult = (
  database: DatabaseSync,
  proof: string,
  resultJson: string,
): void => {
  const changed = database
    .prepare(
      `UPDATE connection_setup_previews SET result_json = ?
       WHERE proof_digest = ? AND claimed_at IS NOT NULL AND result_json IS NULL`,
    )
    .run(resultJson, hashOf(proof)).changes;
  if (Number(changed) !== 1) throw staleSetupConfirmation();
};
