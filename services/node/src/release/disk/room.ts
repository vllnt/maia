import { dirname } from "node:path";

import { Effect, FileSystem } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import { FreeSpace } from "./free-space.js";

/** Bytes a step writes below a path, which need not exist yet. */
export type Need = { readonly bytes: number; readonly path: string };

type Located = Need & { readonly device: number; readonly existing: string };

const nearestExisting = (
  path: string,
): Effect.Effect<string, never, FileSystem.FileSystem> =>
  FileSystem.FileSystem.use((fileSystem) => fileSystem.exists(path)).pipe(
    Effect.orElseSucceed(() => false),
    Effect.flatMap((found) =>
      found || dirname(path) === path
        ? Effect.succeed(path)
        : nearestExisting(dirname(path)),
    ),
  );

const locate = (need: Need) =>
  Effect.gen(function* () {
    const existing = yield* nearestExisting(need.path);
    const { dev } = yield* FileSystem.FileSystem.use((fileSystem) =>
      fileSystem.stat(existing),
    ).pipe(
      Effect.mapError((error) =>
        makeNodeRuntimeError(
          "release_failed",
          `Could not inspect ${existing}: ${error.message}`,
        ),
      ),
    );
    return { ...need, device: Number(dev), existing } satisfies Located;
  });

const mib = (bytes: number): number => Math.ceil(bytes / (1024 * 1024));

const requireGroup = (group: readonly Located[], reserve: number) =>
  Effect.gen(function* () {
    const bytes = group.reduce((sum, need) => sum + need.bytes, 0);
    const free = yield* FreeSpace.use((space) =>
      space.available(group[0]?.existing ?? ""),
    );
    if (free < bytes + reserve) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "release_refused",
          `Not enough free space for ${group.map(({ path }) => path).join(", ")}: ${String(mib(free))} MiB free, ${String(mib(bytes))} MiB needed plus a ${String(mib(reserve))} MiB reserve. Free some space and run the command again. Nothing was changed.`,
          true,
        ),
      );
    }
  });

/**
 * Refuses a step that would leave a filesystem with less than `reserve` free
 * bytes. Paths on one filesystem add up and each filesystem answers for
 * itself. The check writes nothing, so it can run again under a lock.
 */
export const requireRoom = (needs: readonly Need[], reserve: number) =>
  Effect.gen(function* () {
    const located = yield* Effect.forEach(needs, locate);
    yield* Effect.forEach(
      Map.groupBy(located, ({ device }) => device).values(),
      (group) => requireGroup(group, reserve),
      { discard: true },
    );
  });
