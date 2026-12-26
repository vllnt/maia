import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  detectTurnAttachmentMediaType,
  TURN_ATTACHMENT_MEDIA_TYPES,
  type TurnAttachment,
  type TurnAttachmentLimits,
  type TurnAttachmentMediaType,
  turnAttachmentRefusal,
  turnAttachmentSchema,
  type TurnAttachmentUpload,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";

/** A file the Node decoded and checked: what a turn shows of it, and its bytes. */
export type PreparedTurnAttachment = {
  readonly content: Uint8Array;
  readonly record: TurnAttachment;
};

/** A stored file as an executor takes it. */
export type TurnAttachmentContent = {
  readonly content: Uint8Array;
  readonly mediaType: TurnAttachmentMediaType;
  readonly name: string;
};

const refused = (message: string) =>
  makeNodeRuntimeError("turn_attachment_refused", message);

type DecodedUpload = {
  readonly content: Buffer;
  readonly upload: TurnAttachmentUpload;
};

/** The file's own bytes must be the type it claims; the record keeps that type. */
const preparedFile = ({
  content,
  upload,
}: DecodedUpload): PreparedTurnAttachment => {
  const mediaType = detectTurnAttachmentMediaType(content);
  if (mediaType !== upload.mediaType)
    throw refused(
      `Attachment "${upload.name}" is labelled ${upload.mediaType} but its bytes show ${mediaType ?? "a type this Node does not read"}.`,
    );
  return {
    content,
    record: {
      byteLength: content.byteLength,
      mediaType,
      name: upload.name,
      sha256: createHash("sha256").update(content).digest("hex"),
    },
  };
};

/**
 * Decodes what a send carried and applies the limits to it, so a refused file
 * fails here, before any write: the type allow-list, the size cap, and the
 * file's own bytes, which must be the type it claims. A client reads the same
 * limits and applies the same check before it uploads.
 */
export const prepareTurnAttachments = (
  limits: TurnAttachmentLimits,
  uploads: readonly TurnAttachmentUpload[] | undefined,
): readonly PreparedTurnAttachment[] => {
  const files = (uploads ?? []).map((upload) => ({
    content: Buffer.from(upload.data, "base64"),
    upload,
  }));
  const refusal = turnAttachmentRefusal(
    limits,
    files.map(({ content, upload }) => ({
      byteLength: content.byteLength,
      mediaType: upload.mediaType,
      name: upload.name,
    })),
  );
  if (refusal !== undefined) throw refused(refusal);
  return files.map((file) => preparedFile(file));
};

export const insertTurnAttachments = (
  database: DatabaseSync,
  turn: { readonly id: string; readonly sessionId: string },
  files: readonly PreparedTurnAttachment[],
): void => {
  if (files.length === 0) return;
  const insert = database.prepare(
    `INSERT INTO session_turn_attachments(turn_id, ordinal, session_id, name,
       media_type, byte_length, sha256, content)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  files.forEach(({ content, record }, ordinal) => {
    insert.run(
      turn.id,
      ordinal,
      turn.sessionId,
      record.name,
      record.mediaType,
      record.byteLength,
      record.sha256,
      content,
    );
  });
};

const contentRowSchema = Schema.Struct({
  content: Schema.Uint8Array,
  mediaType: Schema.Literals(TURN_ATTACHMENT_MEDIA_TYPES),
  name: Schema.String,
});
const decodeContentRow = Schema.decodeUnknownSync(contentRowSchema);

/** What a turn shows of its files, in send order; none for a turn that carried no file. */
export const readTurnAttachmentRecords = (
  database: DatabaseSync,
  turnId: string,
): readonly TurnAttachment[] =>
  database
    .prepare(
      `SELECT name, media_type AS mediaType, byte_length AS byteLength, sha256
       FROM session_turn_attachments WHERE turn_id = ? ORDER BY ordinal`,
    )
    .all(turnId)
    .map((row) => turnAttachmentSchema.parse(row));

/** The bytes the executor receives with a turn, in send order. */
export const readTurnAttachmentContent = (
  database: DatabaseSync,
  turnId: string,
): readonly TurnAttachmentContent[] =>
  database
    .prepare(
      `SELECT name, media_type AS mediaType, content
       FROM session_turn_attachments WHERE turn_id = ? ORDER BY ordinal`,
    )
    .all(turnId)
    .map((row) => decodeContentRow(row));

const storedFileSchema = Schema.Struct({
  byteLength: Schema.Number,
  content: Schema.Uint8Array,
  mediaType: Schema.Literals(TURN_ATTACHMENT_MEDIA_TYPES),
  name: Schema.String,
  sha256: Schema.String,
});
const decodeStoredFile = Schema.decodeUnknownSync(storedFileSchema);

/**
 * A file a turn of the Session carried, found by the digest of its bytes:
 * the record one turn of it shows, and the bytes. A digest no turn of this
 * Session carried is not found, whatever another Session holds.
 */
export const readSessionAttachment = (
  database: DatabaseSync,
  sessionId: string,
  sha256: string,
): PreparedTurnAttachment => {
  const row = database
    .prepare(
      `SELECT name, media_type AS mediaType, byte_length AS byteLength, sha256,
         content
       FROM session_turn_attachments WHERE session_id = ? AND sha256 = ?
       ORDER BY turn_id, ordinal LIMIT 1`,
    )
    .get(sessionId, sha256);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "No turn of this Session carried a file with that digest.",
    );
  const { content, ...record } = decodeStoredFile(row);
  return { content, record: turnAttachmentSchema.parse(record) };
};
