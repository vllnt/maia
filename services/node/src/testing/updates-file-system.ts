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

/** An I/O error as the file system reports it for `path`. */
const ioError = (path: string) =>
  PlatformError.systemError({
    _tag: "Unknown",
    cause: Object.assign(new Error("EIO"), { code: "EIO" }),
    description: "An I/O error",
    method: "lstat",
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

/**
 * The real file system, except that inspecting `updates/` fails with an
 * I/O error: the `first` time, or `every` time.
 */
export const failingUpdatesInspection = (
  world: ReleaseWorld,
  failing: "every" | "first",
  state: { inspections: number },
) =>
  realExcept((real) => ({
    lstat: (path) => {
      if (path !== world.layout.updatesDirectory) return real.lstat(path);
      state.inspections += 1;
      return failing === "first" && state.inspections > 1
        ? real.lstat(path)
        : Effect.fail(ioError(path));
    },
  }));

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
