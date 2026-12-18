import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Layer, PlatformError } from "effect";

import { type ReleaseWorld, spawnerLayer } from "./release-fixture.js";

/** The real file system with `replaced` in place of some of its methods, and the real process spawner. */
const realExcept = (
  replaced: (real: FileSystem.FileSystem) => Partial<FileSystem.FileSystem>,
) =>
  Layer.mergeAll(
    Layer.effect(
      FileSystem.FileSystem,
      FileSystem.FileSystem.use((real) =>
        Effect.succeed<FileSystem.FileSystem>({ ...real, ...replaced(real) }),
      ),
    ).pipe(Layer.provide(NodeFileSystem.layer)),
    spawnerLayer,
  );

/** An I/O error, or with `ENOENT` a missing path, as the file system reports it for `method` on `path`. */
const ioError = (path: string, method: string, code: "EIO" | "ENOENT") =>
  PlatformError.systemError({
    _tag: code === "EIO" ? "Unknown" : "NotFound",
    cause: Object.assign(new Error(code), { code }),
    description: code === "EIO" ? "An I/O error" : "No such file or folder",
    method,
    module: "FileSystem",
    pathOrDescriptor: path,
  });

/**
 * The real file system, except that `updates/` becomes a link to
 * `swapTo.outside` at its first listing: `before` the listing reads it,
 * or `after`.
 */
export const swappingUpdates = (
  world: ReleaseWorld,
  swapTo: { readonly outside: string; readonly when: "after" | "before" },
  state: { swapped: boolean },
) => {
  const updates = world.layout.updatesDirectory;
  return realExcept((real) => {
    const swap = () => {
      if (state.swapped) return Effect.void;
      state.swapped = true;
      return real
        .rename(updates, join(world.ambientHome, "updates-aside"))
        .pipe(Effect.andThen(real.symlink(swapTo.outside, updates)));
    };
    return {
      readDirectory: (path, options) => {
        if (path !== updates) return real.readDirectory(path, options);
        return swapTo.when === "before"
          ? swap().pipe(Effect.andThen(real.readDirectory(path, options)))
          : real.readDirectory(path, options).pipe(Effect.tap(swap));
      },
    };
  });
};

/** How a call on `updates/` goes wrong, at its `first` or `third` call or at `every` call. */
export type UpdatesTrouble = {
  readonly calls: "every" | "first" | "third";
  readonly ending: "defect" | "error" | "interruption" | "missing";
  readonly method: "lstat" | "readDirectory";
};

/** The end `trouble` gives a call on `path`. */
const endingOf = (trouble: UpdatesTrouble, path: string) =>
  ({
    defect: () => Effect.die(new Error("A defect")),
    error: () => Effect.fail(ioError(path, trouble.method, "EIO")),
    interruption: () => Effect.interrupt,
    missing: () => Effect.fail(ioError(path, trouble.method, "ENOENT")),
  })[trouble.ending]();

/**
 * The real file system, except that `trouble.method` on `updates/` ends
 * in an I/O error, a missing folder, a defect or an interruption, as
 * `trouble` says.
 * `state.calls` counts the calls on `updates/`.
 */
export const troubledUpdates = (
  world: ReleaseWorld,
  trouble: UpdatesTrouble,
  state: { calls: number },
) => {
  const troubledCall = { every: 0, first: 1, third: 3 }[trouble.calls];
  const troubled = <TSuccess>(
    path: string,
    real: Effect.Effect<TSuccess, PlatformError.PlatformError>,
  ) => {
    if (path !== world.layout.updatesDirectory) return real;
    state.calls += 1;
    return troubledCall !== 0 && state.calls !== troubledCall
      ? real
      : endingOf(trouble, path);
  };
  return realExcept((real): Partial<FileSystem.FileSystem> =>
    trouble.method === "lstat"
      ? { lstat: (path) => troubled(path, real.lstat(path)) }
      : {
          readDirectory: (path, options) =>
            troubled(path, real.readDirectory(path, options)),
        },
  );
};

/**
 * The real file system, except that right after the first listing of
 * `updates/` a copy of it, a different folder with the same records, takes
 * its place.
 */
export const copyingUpdatesAfterListing = (
  world: ReleaseWorld,
  state: { swapped: boolean },
) => {
  const updates = world.layout.updatesDirectory;
  const copy = join(world.ambientHome, "updates-copy");
  const aside = join(world.ambientHome, "updates-aside");
  return realExcept((real) => ({
    readDirectory: (path, options) =>
      real.readDirectory(path, options).pipe(
        Effect.tap(() => {
          if (state.swapped || path !== updates) return Effect.void;
          state.swapped = true;
          return real
            .copy(updates, copy)
            .pipe(
              Effect.andThen(real.rename(updates, aside)),
              Effect.andThen(real.rename(copy, updates)),
            );
        }),
      ),
  }));
};
