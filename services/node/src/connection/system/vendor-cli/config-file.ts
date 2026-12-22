import { Buffer } from "node:buffer";
import { constants } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";

import { Data, Effect, Option } from "effect";

/** A CLI's config file larger than this reads as none. */
const MAX_CONFIG_BYTES = 1024 * 1024;

/**
 * A non-blocking open: a FIFO with no writer opens at once, then fails the
 * regular-file check, instead of holding a thread until a writer comes.
 */
const READ_FLAGS =
  process.platform === "win32"
    ? constants.O_RDONLY
    : constants.O_RDONLY | constants.O_NONBLOCK;

/** Maia could not open, check or read the config file. */
export class CliConfigFileError extends Data.TaggedError(
  "CliConfigFileError",
) {}

const attempt = <TValue>(run: () => Promise<TValue>) =>
  Effect.tryPromise({ catch: () => new CliConfigFileError(), try: run });

/** The opened file's text, when that handle is a regular file of at most 1 MiB. */
const readOpened = (
  handle: FileHandle,
): Effect.Effect<Option.Option<string>, CliConfigFileError> =>
  attempt(() => handle.stat()).pipe(
    Effect.flatMap((info) =>
      info.isFile()
        ? attempt(() =>
            handle.read(
              Buffer.alloc(MAX_CONFIG_BYTES + 1),
              0,
              MAX_CONFIG_BYTES + 1,
              0,
            ),
          ).pipe(
            Effect.map(({ buffer, bytesRead }) =>
              bytesRead > MAX_CONFIG_BYTES
                ? Option.none()
                : Option.some(buffer.toString("utf8", 0, bytesRead)),
            ),
          )
        : Effect.succeedNone,
    ),
  );

/**
 * A CLI's config file as Maia reads it, at setup and at a worker's launch:
 * one open, a link's target counting as the file, then the checks on that
 * open handle. A regular file of at most 1 MiB gives its text; anything else
 * (a FIFO, a device, a folder or a larger file) gives none and is never
 * read. A file Maia cannot open or read fails.
 */
export const readCliConfigFile = (
  path: string,
): Effect.Effect<Option.Option<string>, CliConfigFileError> =>
  Effect.acquireUseRelease(
    attempt(() => open(path, READ_FLAGS)),
    readOpened,
    (handle) => Effect.ignore(attempt(() => handle.close())),
  );
