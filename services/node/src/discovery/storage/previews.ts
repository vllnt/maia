import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import type { PreviewInput, PreviewKind, StoredPreview } from "./model.js";

/** Open previews one Node keeps; confirmed ones go a day after expiry. */
const MAXIMUM_OPEN_PREVIEWS = 256;
const CONFIRMED_RETENTION_MILLISECONDS = 24 * 60 * 60 * 1000;

const previewDigest = (previewId: string): string =>
  createHash("sha256").update(previewId).digest("hex");

const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

const previewRowSchema = Schema.Struct({
  actorId: Schema.String,
  commandId: Schema.String,
  expiresAt: Schema.String,
  previewDigest: Schema.String,
  previewJson: Schema.String,
  state: Schema.Literals(["confirmed", "open"]),
});

const PREVIEW_COLUMNS = `actor_id AS actorId, command_id AS commandId,
  expires_at AS expiresAt, preview_digest AS previewDigest,
  preview_json AS previewJson, state`;

const decodeRow = (row: unknown): StoredPreview | undefined =>
  row === undefined
    ? undefined
    : Schema.decodeUnknownSync(previewRowSchema)(row);

export const readPreview = (
  database: DatabaseSync,
  kind: PreviewKind,
  previewId: string,
): StoredPreview | undefined =>
  decodeRow(
    database
      .prepare(
        `SELECT ${PREVIEW_COLUMNS} FROM discovery_previews
         WHERE preview_digest = ? AND kind = ?`,
      )
      .get(previewDigest(previewId), kind),
  );

/** The preview a command stored, of any actor, so a retry can replay it. */
export const readPreviewByCommand = (
  database: DatabaseSync,
  kind: PreviewKind,
  commandId: string,
): StoredPreview | undefined =>
  decodeRow(
    database
      .prepare(
        `SELECT ${PREVIEW_COLUMNS} FROM discovery_previews
         WHERE command_id = ? AND kind = ?`,
      )
      .get(commandId, kind),
  );

const prunePreviews = (database: DatabaseSync, now: string): void => {
  const retained = new Date(
    Date.parse(now) - CONFIRMED_RETENTION_MILLISECONDS,
  ).toISOString();
  database
    .prepare(
      `DELETE FROM discovery_previews
       WHERE (state = 'open' AND expires_at <= ?)
         OR (state = 'confirmed' AND expires_at <= ?)`,
    )
    .run(now, retained);
};

const requireCapacity = (database: DatabaseSync, commandId: string): void => {
  const open = database
    .prepare("SELECT 1 FROM discovery_previews WHERE state = 'open' LIMIT ?")
    .all(MAXIMUM_OPEN_PREVIEWS).length;
  const used =
    database
      .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
      .get(commandId) !== undefined ||
    database
      .prepare("SELECT 1 FROM discovery_previews WHERE command_id = ?")
      .get(commandId) !== undefined;
  if (open >= MAXIMUM_OPEN_PREVIEWS || used)
    throw conflict("The preview command or preview capacity is used up.");
};

export const storePreview = (
  database: DatabaseSync,
  input: PreviewInput,
  now: string,
): void => {
  prunePreviews(database, now);
  requireCapacity(database, input.commandId);
  database
    .prepare(
      `INSERT INTO discovery_previews(
        preview_digest, kind, actor_id, command_id, preview_json, expires_at,
        state
      ) VALUES (?, ?, ?, ?, ?, ?, 'open')`,
    )
    .run(
      previewDigest(input.previewId),
      input.kind,
      input.actorId,
      input.commandId,
      input.previewJson,
      input.expiresAt,
    );
};

/**
 * Moves an open, unexpired preview to a new ID: Maia keeps the digest of
 * an ID and never the ID, so a replay hands out a fresh one and the earlier
 * ID stops confirming. It compares and sets the digest the replay read, so
 * of two overlapping replays the first answers and the second conflicts:
 * every ID a replay answered with confirms until a later replay.
 */
export const reissuePreview = (
  database: DatabaseSync,
  input: Omit<PreviewInput, "expiresAt" | "previewJson"> & {
    readonly replacedDigest: string;
  },
  now: string,
): void => {
  const changed = database
    .prepare(
      `UPDATE discovery_previews SET preview_digest = ?
       WHERE command_id = ? AND kind = ? AND actor_id = ? AND state = 'open'
         AND expires_at > ? AND preview_digest = ?`,
    )
    .run(
      previewDigest(input.previewId),
      input.commandId,
      input.kind,
      input.actorId,
      now,
      input.replacedDigest,
    ).changes;
  if (Number(changed) !== 1)
    throw conflict(
      "The preview is no longer open or another retry replayed it; preview again.",
    );
};

/** A preview confirms once; the row stays so a retry replays its receipt. */
export const consumePreview = (
  database: DatabaseSync,
  previewId: string,
): void => {
  const changed = database
    .prepare(
      `UPDATE discovery_previews SET state = 'confirmed'
       WHERE preview_digest = ? AND state = 'open'`,
    )
    .run(previewDigest(previewId)).changes;
  if (Number(changed) !== 1)
    throw conflict("The confirmation no longer matches an open preview.");
};
