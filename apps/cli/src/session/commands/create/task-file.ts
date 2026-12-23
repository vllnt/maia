import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { MAX_SESSION_CREATION_TASKS, MAX_TURN_INPUT_BYTES } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { CliArgumentError } from "../../../command-line/index.js";

/** Every task at its bound, each on its own line. */
export const MAX_TASK_FILE_BYTES =
  MAX_SESSION_CREATION_TASKS * (MAX_TURN_INPUT_BYTES + 2);

const unreadable = () =>
  new CliArgumentError("Option '--from-file' must name a readable file.");

/**
 * Reads a task file of at most `MAX_TASK_FILE_BYTES` UTF-8 bytes; a larger,
 * missing or non-UTF-8 file is a usage error that names no path.
 */
export const readTaskFile = (
  path: string,
): Effect.Effect<string, CliArgumentError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type !== "File") return yield* unreadable();
    if (Number(info.size) > MAX_TASK_FILE_BYTES)
      return yield* new CliArgumentError(
        `Option '--from-file' must name a file of at most ${String(MAX_TASK_FILE_BYTES)} bytes.`,
      );
    const bytes = yield* fs.readFile(path);
    if (bytes.byteLength > MAX_TASK_FILE_BYTES) return yield* unreadable();
    return yield* Effect.try({
      catch: () =>
        new CliArgumentError("Option '--from-file' must name a UTF-8 file."),
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    });
  }).pipe(
    Effect.catchTag("PlatformError", () => Effect.fail(unreadable())),
    Effect.provide(NodeFileSystem.layer),
  );
