import { Effect, FileSystem, Layer, PlatformError } from "effect";

import { withHandleMethods } from "./file-handle.js";

export type CrashingFileSystem = {
  readonly layer: Layer.Layer<
    FileSystem.FileSystem,
    never,
    FileSystem.FileSystem
  >;
  /** The count of changing operations attempted, the failed ones included. */
  readonly operations: () => number;
};

type Fallible = Effect.Effect<unknown, PlatformError.PlatformError>;

/**
 * Runs `run` while the file system lives. When the crash comes, `tear` (if
 * the mode is `torn` and the operation writes) leaves the first half of the
 * write on disk before the failure, as a power loss mid-write does.
 */
type Gate = <TSuccess, TServices>(
  method: string,
  run: () => Effect.Effect<TSuccess, PlatformError.PlatformError, TServices>,
  tear?: () => Fallible,
) => Effect.Effect<TSuccess, PlatformError.PlatformError, TServices>;

const crash = (method: string) =>
  Effect.fail(
    PlatformError.systemError({
      _tag: "Unknown",
      description: "The process died here.",
      method,
      module: "FileSystem",
    }),
  );

const guardedBy =
  (gate: Gate) =>
  <TArguments extends readonly unknown[], TSuccess, TServices>(
    method: string,
    run: (
      ...arguments_: TArguments
    ) => Effect.Effect<TSuccess, PlatformError.PlatformError, TServices>,
  ) =>
  (...arguments_: TArguments) =>
    gate(method, () => run(...arguments_));

const tearingHandle = (file: FileSystem.File, gate: Gate) =>
  withHandleMethods(file, {
    writeAll: (buffer) =>
      gate(
        "writeAll",
        () => file.writeAll(buffer),
        () => file.writeAll(buffer.subarray(0, buffer.length >> 1)),
      ),
  });

const writingMethods = (
  real: FileSystem.FileSystem,
  gate: Gate,
): Pick<FileSystem.FileSystem, "open" | "writeFile" | "writeFileString"> => ({
  open: (path, options) =>
    options?.flag === undefined || options.flag === "r"
      ? real.open(path, options)
      : gate("open", () => real.open(path, options)).pipe(
          Effect.map((file) => tearingHandle(file, gate)),
        ),
  writeFile: (path, data, options) =>
    gate(
      "writeFile",
      () => real.writeFile(path, data, options),
      () => real.writeFile(path, data.subarray(0, data.length >> 1), options),
    ),
  writeFileString: (path, data, options) =>
    gate(
      "writeFileString",
      () => real.writeFileString(path, data, options),
      () =>
        real.writeFileString(path, data.slice(0, data.length >> 1), options),
    ),
});

const crashingMethods = (
  real: FileSystem.FileSystem,
  gate: Gate,
): FileSystem.FileSystem => {
  const guarded = guardedBy(gate);
  return {
    ...real,
    chmod: guarded("chmod", real.chmod),
    copy: guarded("copy", real.copy),
    copyFile: guarded("copyFile", real.copyFile),
    link: guarded("link", real.link),
    makeDirectory: guarded("makeDirectory", real.makeDirectory),
    makeTempDirectory: guarded("makeTempDirectory", real.makeTempDirectory),
    makeTempFile: guarded("makeTempFile", real.makeTempFile),
    remove: guarded("remove", real.remove),
    rename: guarded("rename", real.rename),
    symlink: guarded("symlink", real.symlink),
    truncate: guarded("truncate", real.truncate),
    utimes: guarded("utimes", real.utimes),
    ...writingMethods(real, gate),
  };
};

/**
 * The file system until `allowed` changing operations have run; the next one
 * and every one after it fail, so the work stops where a killed process
 * would stop and its cleanup cannot run. In `torn` mode the failing write
 * first lands its first half on disk.
 */
export const crashingFileSystem = (
  allowed: number,
  mode: "clean" | "torn" = "clean",
): CrashingFileSystem => {
  const state = { operations: 0 };
  const gate: Gate = (method, run, tear) =>
    Effect.suspend(() => {
      state.operations += 1;
      if (state.operations <= allowed) return run();
      return mode === "torn" &&
        state.operations === allowed + 1 &&
        tear !== undefined
        ? tear().pipe(Effect.ignore, Effect.andThen(crash(method)))
        : crash(method);
    });
  const layer = Layer.effect(
    FileSystem.FileSystem,
    FileSystem.FileSystem.use((real) =>
      Effect.succeed(crashingMethods(real, gate)),
    ),
  );
  return { layer, operations: () => state.operations };
};
