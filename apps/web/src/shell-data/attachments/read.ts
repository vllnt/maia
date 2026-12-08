import { MAX_TURN_ATTACHMENT_BYTES } from "@maiaos/protocol";
import {
  detectTurnAttachmentMediaType,
  isTextTurnAttachment,
} from "@maiaos/sdk";
import { Effect, Result } from "effect";
import { Base64 } from "effect/encoding";

import { type Connection, readNode } from "../../connection";
import type {
  AttachedFile,
  AttachmentPolicy,
  AttachmentUpload,
  ReadFiles,
} from "../../preview-shell";

/** What the page says when the Node gave no policy: the "+" stays off with these words. */
export const POLICY_UNREAD =
  "The Node did not say which files this Session takes. Try again later.";

/** Why a chat with no Session yet takes no files: the Node judges files per Session. */
export const NO_SESSION_YET =
  "Files go with messages to a Session. Send the first message, then attach.";

/**
 * What a Session's next message may carry (`turn.attachment.policy`). It
 * never fails: a read the Node did not answer is a policy that says so.
 */
export const readAttachmentPolicy = (
  sessionId: string,
): Effect.Effect<AttachmentPolicy, never, Connection> =>
  readNode((client, options) =>
    client.showTurnAttachmentPolicy({ sessionId }, options),
  ).pipe(
    Effect.map(({ accepted, maxBytes, mediaTypes }): AttachmentPolicy => ({
      accepted,
      maxBytes,
      mediaTypes,
      status: "ready",
    })),
    Effect.catch(() =>
      Effect.succeed<AttachmentPolicy>({
        status: "failed",
        text: POLICY_UNREAD,
      }),
    ),
  );

/** What the transcript says when the Node did not return a file. */
export const FILE_UNREAD = "The Node did not return this file.";

/**
 * A page or drawing a turn of the Session carried (`turn.attachment.read`),
 * as its text. It never fails: a read the Node did not answer, or a file of
 * another type, is a file that says so.
 */
export const readAttachedFile = (
  sessionId: string,
  sha256: string,
): Effect.Effect<AttachedFile, never, Connection> =>
  readNode((client, options) =>
    client.readTurnAttachment({ sessionId, sha256 }, options),
  ).pipe(
    Effect.map(({ attachment: { mediaType }, data }): AttachedFile => {
      if (!isTextTurnAttachment(mediaType))
        return { status: "failed", text: FILE_UNREAD };
      const text = Base64.decodeString(data);
      return Result.isSuccess(text)
        ? { mediaType, status: "ready", text: text.success }
        : { status: "failed", text: FILE_UNREAD };
    }),
    Effect.catch(() =>
      Effect.succeed<AttachedFile>({ status: "failed", text: FILE_UNREAD }),
    ),
  );

/** The browser's type for a file, or a generic one when it gave none. */
const claimedType = (file: File): string =>
  file.type === "" ? "application/octet-stream" : file.type;

/** A file's bytes, read and encoded. */
const readBytes = (file: File) =>
  Effect.tryPromise({
    catch: () => file.name,
    try: () => file.arrayBuffer(),
  }).pipe(
    Effect.map((buffer): AttachmentUpload => {
      const bytes = new Uint8Array(buffer);
      return {
        byteLength: bytes.byteLength,
        data: Base64.encode(bytes),
        mediaType: detectTurnAttachmentMediaType(bytes) ?? claimedType(file),
        name: file.name,
      };
    }),
    Effect.result,
  );

/**
 * One file as a turn carries it. The type is the one its bytes show, so a
 * renamed file counts as what it holds; a file whose bytes show no type
 * the Node knows keeps the browser's type, which the policy then refuses.
 * A file over the most any Node takes stays unread, so a pick over that never
 * holds up the page: it keeps its size and no bytes, and the policy's size
 * cap, never above that most, refuses it.
 */
const readOne = (file: File) =>
  file.size > MAX_TURN_ATTACHMENT_BYTES
    ? Effect.succeed<AttachmentUpload>({
        byteLength: file.size,
        data: "",
        mediaType: claimedType(file),
        name: file.name,
      }).pipe(Effect.result)
    : readBytes(file);

/**
 * Reads the files a person picked, one at a time, in their order. A file
 * the browser cannot read goes to `unreadable`; it never stops the rest.
 */
export const readFiles = (files: readonly File[]): Effect.Effect<ReadFiles> =>
  Effect.forEach(files, readOne, { concurrency: 1 }).pipe(
    Effect.map((results) => ({
      files: results.flatMap((result) =>
        result._tag === "Success" ? [result.success] : [],
      ),
      unreadable: results.flatMap((result) =>
        result._tag === "Failure" ? [result.failure] : [],
      ),
    })),
  );
