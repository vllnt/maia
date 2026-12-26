import { basename } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  detectTurnAttachmentMediaType,
  MAX_TURN_ATTACHMENTS,
  type TurnAttachmentPolicyResult,
  turnAttachmentRefusal,
  turnAttachmentSizeRefusal,
  type TurnAttachmentUpload,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type { CliNodeResult } from "../../../local-node/index.js";

const unreadable = (path: string) =>
  `Attachment "${basename(path)}" must name a readable file.`;

const sizeOf = (fs: FileSystem.FileSystem, path: string) =>
  fs.stat(path).pipe(
    Effect.filterOrFail(
      (info) => info.type === "File",
      () => unreadable(path),
    ),
    Effect.map((info) => Number(info.size)),
    Effect.mapError(() => unreadable(path)),
  );

/** A file with the type its own bytes show: the name an extension claims counts for nothing. */
const readFile = (fs: FileSystem.FileSystem, path: string) =>
  fs.readFile(path).pipe(
    Effect.map((bytes) => ({
      bytes,
      mediaType:
        detectTurnAttachmentMediaType(bytes) ?? "application/octet-stream",
      name: basename(path),
    })),
    Effect.mapError(() => unreadable(path)),
  );

/** Why the Session takes none of these files, from what the policy says before any file opens. */
const unadmitted = (
  paths: readonly string[],
  policy: TurnAttachmentPolicyResult,
): string | undefined => {
  if (!policy.accepted) return "This Session's executor takes no attachments.";
  return paths.length > MAX_TURN_ATTACHMENTS
    ? `A turn takes at most ${String(MAX_TURN_ATTACHMENTS)} attachments; ${String(paths.length)} were named.`
    : undefined;
};

/**
 * The files `--attach` names, checked against what the Node accepts for this
 * Session before any opens in full or goes out. An executor that takes no
 * files, more files than a turn takes, a total over the size cap and a file whose own bytes
 * are not an accepted type each fail here with the Node's own reason, so
 * nothing leaves the machine.
 */
const load = (paths: readonly string[], policy: TurnAttachmentPolicyResult) =>
  Effect.gen(function* () {
    const early = unadmitted(paths, policy);
    if (early !== undefined) return yield* Effect.fail(early);
    const fs = yield* FileSystem.FileSystem;
    const sizes = yield* Effect.forEach(paths, (path) => sizeOf(fs, path));
    const oversize = turnAttachmentSizeRefusal(
      policy,
      sizes.map((byteLength) => ({ byteLength })),
    );
    if (oversize !== undefined) return yield* Effect.fail(oversize);
    const files = yield* Effect.forEach(paths, (path) => readFile(fs, path));
    const refusal = turnAttachmentRefusal(
      policy,
      files.map(({ bytes, mediaType, name }) => ({
        byteLength: bytes.byteLength,
        mediaType,
        name,
      })),
    );
    if (refusal !== undefined) return yield* Effect.fail(refusal);
    return files.map(({ bytes, mediaType, name }): TurnAttachmentUpload => ({
      data: Buffer.from(bytes).toString("base64"),
      mediaType,
      name,
    }));
  });

/**
 * Reads and checks the named files for `turn send`. A refusal carries the
 * Node's own error code, so a script handles a client-side and a Node-side
 * refusal alike.
 */
export const readTurnAttachments = (
  paths: readonly string[],
  policy: TurnAttachmentPolicyResult,
): Effect.Effect<CliNodeResult<readonly TurnAttachmentUpload[]>> =>
  load(paths, policy).pipe(
    Effect.map((value): CliNodeResult<readonly TurnAttachmentUpload[]> => ({
      ok: true,
      value,
    })),
    Effect.catch((error: string) =>
      Effect.succeed<CliNodeResult<readonly TurnAttachmentUpload[]>>({
        error: {
          code: "turn_attachment_refused",
          message: error,
          retryable: false,
        },
        ok: false,
      }),
    ),
    Effect.provide(NodeFileSystem.layer),
  );
