import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type { CliIo } from "../command-line/emit/index.js";
import { CliArgumentError } from "../command-line/input/index.js";

/**
 * How much of a file or standard input the CLI reads before it refuses. It
 * protects this process alone: the protocol schema owns the limit of a text
 * and names it when the text is over.
 */
const READ_LIMIT_BYTES = 1024 * 1024;
const STDIN_CHUNKS = 1024;
/** `--file -` names standard input, as in most commands. */
const STDIN = "-";

const unreadable = (option: string) =>
  new CliArgumentError(`Option '${option}' must name a readable file.`);

/**
 * Reads a text file: a regular, UTF-8 file within the read limit. A usage
 * error names `option`, the option that gave the path, and never the path.
 */
export const readTextFile = (
  path: string,
  option = "--file",
): Effect.Effect<string, CliArgumentError> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type !== "File") return yield* unreadable(option);
    if (Number(info.size) > READ_LIMIT_BYTES)
      return yield* new CliArgumentError(
        `Option '${option}' must name a file of at most ${String(READ_LIMIT_BYTES)} bytes.`,
      );
    const bytes = yield* fs.readFile(path);
    return yield* Effect.try({
      catch: () =>
        new CliArgumentError(`Option '${option}' must name a UTF-8 file.`),
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    });
  }).pipe(
    Effect.catchTag("PlatformError", () => Effect.fail(unreadable(option))),
    Effect.provide(NodeFileSystem.layer),
  );

/**
 * A command's text input, verbatim: from `--file`, or from standard input when
 * `--file -` says so or no `--file` appears and standard input is not a
 * terminal. It never prompts: a terminal and no `--file` is a usage error.
 * `noun` names the text for the person ("goal", "instructions").
 */
export const readTextInput = (
  file: string | undefined,
  { stdin, stdinIsTerminal }: Pick<CliIo, "stdin" | "stdinIsTerminal">,
  noun: string,
): Effect.Effect<string, CliArgumentError> => {
  if (file !== undefined && file !== STDIN) return readTextFile(file);
  if (file === undefined && stdinIsTerminal === true)
    return Effect.fail(
      new CliArgumentError(
        `Give the ${noun} with '--file <path>', or on standard input.`,
      ),
    );
  return stdin === undefined
    ? Effect.fail(new CliArgumentError("Standard input is unavailable."))
    : stdin({
        label: noun,
        maxBytes: READ_LIMIT_BYTES,
        maxChunks: STDIN_CHUNKS,
      });
};
