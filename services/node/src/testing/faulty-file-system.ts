import { Effect, FileSystem, Layer, PlatformError } from "effect";

import { withHandleMethods } from "./update/index.js";

/**
 * The operation that fails, and the paths it fails for. `skipsDescent` fails
 * nothing: a recursive listing leaves out everything below a matching folder,
 * as Node's does when its own stat of that folder fails.
 */
export type FileSystemFault = {
  readonly method:
    "open" | "readDirectory" | "readLink" | "skipsDescent" | "stat" | "sync";
  readonly path: RegExp;
};

const eio = (method: string, path: string) =>
  Effect.fail(
    PlatformError.systemError({
      _tag: "Unknown",
      description: "Input/output error",
      method,
      module: "FileSystem",
      pathOrDescriptor: path,
    }),
  );

const failsAt = (fault: FileSystemFault, method: string, path: string) =>
  fault.method === method && fault.path.test(path);

const openReading =
  (
    real: FileSystem.FileSystem,
    fault: FileSystemFault,
  ): FileSystem.FileSystem["open"] =>
  (path, options) => {
    const reading = options?.flag === undefined || options.flag === "r";
    if (!reading || !fault.path.test(path)) {
      return real.open(path, options);
    }
    if (fault.method === "open") {
      return eio("open", path);
    }
    return real
      .open(path, options)
      .pipe(
        Effect.map((file) =>
          fault.method === "sync"
            ? withHandleMethods(file, { sync: eio("sync", path) })
            : file,
        ),
      );
  };

/** The entries of a recursive listing that sit below no folder the fault matches. */
const withoutDescent = (
  fault: FileSystemFault,
  path: string,
  entries: readonly string[],
) =>
  entries.filter((entry) => {
    const parts = entry.split("/").slice(0, -1);
    return !parts.some((_, index) =>
      fault.path.test(`${path}/${parts.slice(0, index + 1).join("/")}`),
    );
  });

const readDirectoryOf =
  (
    real: FileSystem.FileSystem,
    fault: FileSystemFault,
  ): FileSystem.FileSystem["readDirectory"] =>
  (path, options) =>
    failsAt(fault, "readDirectory", path)
      ? eio("readDirectory", path)
      : real
          .readDirectory(path, options)
          .pipe(
            Effect.map((entries) =>
              fault.method === "skipsDescent" && options?.recursive === true
                ? withoutDescent(fault, path, entries)
                : entries,
            ),
          );

/**
 * The file system with one inspection or flush failing, as a disk that
 * answers `EIO` does: `stat`, `readLink` or `readDirectory` of a matching
 * path, opening a matching path to read it, or flushing its handle.
 * Everything else is real.
 */
export const faultyFileSystem = (
  fault: FileSystemFault,
): Layer.Layer<FileSystem.FileSystem, never, FileSystem.FileSystem> =>
  Layer.effect(
    FileSystem.FileSystem,
    FileSystem.FileSystem.use((real) =>
      Effect.succeed<FileSystem.FileSystem>({
        ...real,
        open: openReading(real, fault),
        readDirectory: readDirectoryOf(real, fault),
        readLink: (path) =>
          failsAt(fault, "readLink", path)
            ? eio("readLink", path)
            : real.readLink(path),
        stat: (path) =>
          failsAt(fault, "stat", path) ? eio("stat", path) : real.stat(path),
      }),
    ),
  );
