import { dirname, join, resolve, sep } from "node:path";

import { Effect, FileSystem } from "effect";

import type { RemoteInstallError } from "../../install/index.js";
import {
  type ArchiveEntry,
  type ArchiveLimits,
  DEFAULT_LIMITS,
  linkTarget,
  readArchive,
  refuse,
} from "../tar/index.js";
export { type ArchiveLimits } from "../tar/index.js";
export { readArchive } from "../tar/index.js";

/** The staging directory as given and as the disk resolves it, which differ when a link leads to it. */
type Root = { readonly path: string; readonly real: string };

/** Whether a path below the root resolves on disk to the place its name gives, with no link on the way. */
const resolvesInPlace = (root: Root, relative: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem
      .realPath(join(root.path, relative))
      .pipe(Effect.map((found) => found === join(root.real, relative))),
  );

/**
 * Writes a link once the folder that holds it and the place it names both
 * resolve in place. The archive checks keep links off every path, but a disk
 * may fold two names into one by rules they cannot know; this check reads the
 * disk itself.
 */
const writeLink = (root: Root, entry: ArchiveEntry, link: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const target = linkTarget(entry, link);
    const inPlace =
      target !== undefined &&
      (yield* resolvesInPlace(root, dirname(entry.path))) &&
      (yield* resolvesInPlace(root, target));
    if (!inPlace) {
      return yield* Effect.fail(
        refuse("An archive link would resolve through a link on the disk."),
      );
    }
    yield* fileSystem.symlink(link, join(root.path, entry.path));
  });

const writeEntry = (root: Root, entry: ArchiveEntry) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const target = resolve(root.path, entry.path);
    if (target !== root.path && !target.startsWith(`${root.path}${sep}`)) {
      return yield* Effect.fail(
        refuse("An archive path leaves the staging directory."),
      );
    }
    if (entry.directory) {
      return yield* fileSystem.makeDirectory(target, { recursive: true });
    }
    yield* fileSystem.makeDirectory(dirname(target), { recursive: true });
    if (entry.link !== undefined) {
      return yield* writeLink(root, entry, entry.link);
    }
    yield* fileSystem.writeFile(target, entry.data, {
      mode: entry.executable ? 0o755 : 0o644,
    });
  });

/** The entries with every link after every folder and file, so no write goes through a link. */
const linksLast = (
  entries: readonly ArchiveEntry[],
): readonly ArchiveEntry[] => [
  ...entries.filter(({ link }) => link === undefined),
  ...entries.filter(({ link }) => link !== undefined),
];

/**
 * Writes the package a tarball holds into `destination`, which must be an
 * empty directory the caller owns. The whole archive gets checked before the
 * first write, so a refused archive writes nothing. Links come last, each
 * after a check on disk that no link is on its way.
 */
export const unpackArchive = (
  compressed: Uint8Array,
  destination: string,
  limits: ArchiveLimits = DEFAULT_LIMITS,
): Effect.Effect<void, RemoteInstallError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const entries = yield* readArchive(compressed, limits);
    const path = resolve(destination);
    yield* fileSystem.makeDirectory(path, { recursive: true });
    const root: Root = { path, real: yield* fileSystem.realPath(path) };
    yield* Effect.forEach(
      linksLast(entries),
      (entry) => writeEntry(root, entry),
      { discard: true },
    );
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(
        refuse("Could not unpack the release into its staging directory."),
      ),
    ),
  );
