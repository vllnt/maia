import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { SKILLS_SYNC_LIMITS } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { decodeJsonText } from "../command-line/emit/index.js";
import { CliArgumentError } from "../command-line/input/index.js";

/**
 * How much of a set file the CLI reads before it refuses: twice the base64 of
 * a full set's content, which leaves room for its digests, paths and names.
 * The protocol schema then enforces the set's own bounds and names the limit
 * a set passes.
 */
const READ_LIMIT_BYTES = 2 * Math.ceil(SKILLS_SYNC_LIMITS.setBytes / 3) * 4;

const unreadable = () =>
  new CliArgumentError("The set must name a readable file.");

/** A regular UTF-8 file within the read limit; a usage error names no path. */
const readSetText = (path: string): Effect.Effect<string, CliArgumentError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type !== "File") return yield* unreadable();
    if (Number(info.size) > READ_LIMIT_BYTES)
      return yield* new CliArgumentError(
        `The set file must hold at most ${String(READ_LIMIT_BYTES)} bytes.`,
      );
    const bytes = yield* fs.readFile(path);
    return yield* Effect.try({
      catch: () => new CliArgumentError("The set file must be UTF-8."),
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    });
  }).pipe(
    Effect.catchTag("PlatformError", () => Effect.fail(unreadable())),
    Effect.provide(NodeFileSystem.layer),
  );

/**
 * The set a file holds, as JSON, still unchecked: the CLI checks the file's
 * size and that it holds one JSON document, and the protocol schema checks the
 * set before any request leaves.
 */
export const readSetFile = (
  path: string,
): Effect.Effect<unknown, CliArgumentError> =>
  Effect.flatMap(readSetText(path), (text) =>
    decodeJsonText(
      text,
      () => new CliArgumentError("The set file must be one JSON document."),
    ),
  );
