import { join } from "node:path";

import { Effect, FileSystem } from "effect";

import { readStatus } from "../../release/index.js";
import { acquireProcessOwnedLock, ProfilePaths } from "../../runtime/index.js";

import { platformLayer } from "./spawners.js";
import type { ReleaseWorld } from "./world.js";

/** Sets what the fake build in a profile's runtime root says `state check` finds. */
export const setVerdict = (
  world: ReleaseWorld,
  verdict: string,
  schemaVersion?: number,
) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.writeFileString(
      join(world.runtimeRoot, "verdict"),
      `${verdict}${schemaVersion === undefined ? "" : ` ${String(schemaVersion)}`}\n`,
    ),
  );

export const PROFILE = "default";

/** The sorted names in a folder; none when it does not exist. */
export const names = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readDirectory(path),
  ).pipe(
    Effect.map((entries) => entries.toSorted()),
    Effect.orElseSucceed((): string[] => []),
  );

/** The selection `current` holds, read without changing anything. */
export const selectionOf = (world: ReleaseWorld) =>
  readStatus(world.layout).pipe(
    Effect.provide(platformLayer),
    Effect.map(({ selection }) => selection),
  );

export const databasePathOf = (world: ReleaseWorld) =>
  ProfilePaths.use((paths) =>
    paths.locateDatabase({
      profile: PROFILE,
      runtimeRootOverride: world.runtimeRoot,
    }),
  ).pipe(Effect.provide(ProfilePaths.layer));

/** Holds the profile's instance lock as a running Node does; release it to stop the Node. */
export const holdProfile = (world: ReleaseWorld) =>
  Effect.gen(function* () {
    const paths = yield* ProfilePaths.use((profilePaths) =>
      profilePaths.resolve({
        profile: PROFILE,
        runtimeRootOverride: world.runtimeRoot,
      }),
    ).pipe(Effect.provide(ProfilePaths.layer));
    return yield* acquireProcessOwnedLock(paths.lockPath, {
      instanceId: "node-1",
      pid: process.pid,
      startedAt: "2026-10-23T00:00:00.000Z",
    });
  });
