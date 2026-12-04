import { detectTurnAttachmentMediaType } from "@maiaos/sdk";
import { Effect } from "effect";
import { Base64 } from "effect/encoding";

import { type Connection, readNode } from "../../connection";
import type {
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

/**
 * One file as a turn carries it. The type is the one its bytes show, so a
 * renamed file counts as what it holds; a file whose bytes show no type
 * the Node knows keeps the browser's type, which the policy then refuses.
 */
const readOne = (file: File) =>
  Effect.tryPromise({
    catch: () => file.name,
    try: () => file.arrayBuffer(),
  }).pipe(
    Effect.map((buffer): AttachmentUpload => {
      const bytes = new Uint8Array(buffer);
      return {
        byteLength: bytes.byteLength,
        data: Base64.encode(bytes),
        mediaType:
          detectTurnAttachmentMediaType(bytes) ??
          (file.type === "" ? "application/octet-stream" : file.type),
        name: file.name,
      };
    }),
    Effect.result,
  );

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
