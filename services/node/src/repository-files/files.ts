import { isAbsolute, relative } from "node:path";

import { Effect, type FileSystem, Option } from "effect";

/** A repository file larger than this is never read. */
const MAX_FILE_BYTES = 1024 * 1024;

/** Whether `path` lies in `root` or is `root` itself. */
export const within = (root: string, path: string): boolean => {
  const fromRoot = relative(root, path);
  return (
    fromRoot === "" || (!fromRoot.startsWith("..") && !isAbsolute(fromRoot))
  );
};

/**
 * The bytes of a regular file of the repository: none for a file that is
 * missing, unreadable, larger than 1 MiB or not a regular file, and for a
 * link whose real path `accepts` refuses, so a link reaches another file
 * the Node reads there and nothing else.
 */
export const readRepositoryFile = (
  files: FileSystem.FileSystem,
  accepts: (real: string) => boolean,
  path: string,
): Effect.Effect<
  Option.Option<{ readonly bytes: Uint8Array; readonly real: string }>
> =>
  Effect.gen(function* () {
    const real = yield* files.realPath(path);
    if (!accepts(real)) return Option.none();
    const info = yield* files.stat(real);
    if (info.type !== "File" || Number(info.size) > MAX_FILE_BYTES)
      return Option.none();
    return Option.some({ bytes: yield* files.readFile(real), real });
  }).pipe(Effect.orElseSucceed(() => Option.none()));

/** The repository's real root; none when the Node cannot resolve it. */
export const realRootOf = (
  files: FileSystem.FileSystem,
  root: string,
): Effect.Effect<Option.Option<string>> =>
  files.realPath(root).pipe(Effect.option);
