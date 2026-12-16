import { join } from "node:path";

import { Effect, FileSystem } from "effect";

import { keyValues, LOCAL_RESTORE_POINT } from "../remote/host/index.js";

import { literally, matchingProcesses } from "./child-process.js";
import { managedInstallsOf } from "./guard.js";
import {
  channelOfVersion,
  compareVersions,
  refuse,
  type ReleaseLayout,
  versionDirectory,
} from "./layout.js";
import {
  canonicalPath,
  failedTo,
  isSymlink,
  listInstalled,
  nonce,
  readSelection,
  syncDirectory,
} from "./store.js";
import { listUpdates } from "./update-record.js";

/**
 * A removed version moves under this prefix before its files go, so a crash
 * mid-removal leaves no half version under its own name. No installable
 * version starts with a dot, so the listing of installs never reads one.
 */
export const REMOVING_PREFIX = ".removing-";

export type KeptVersion = {
  readonly reason: string;
  readonly version: string;
};

/** What the clean-up after an install, an update or a switch did to the completed installs. */
export type PruneReport = {
  readonly kept: readonly KeptVersion[];
  readonly removed: readonly string[];
  /** Why the clean-up removed nothing, when the command could not tell what is safe to remove. */
  readonly skipped?: string;
};

/** Every version that stays whatever runs, each with the reason it stays, first reason first. */
export type Keepers = ReadonlyMap<string, string>;

type KeeperInput = {
  /** The versions the running command installed or targets. */
  readonly command: readonly string[];
  readonly current: string;
  readonly installed: readonly string[];
  /** The versions the tree of the selected Node.js lies in. */
  readonly interpreter: readonly string[];
  readonly previous?: string;
  /** The versions the restore point of the last switch names. */
  readonly restorePoint: readonly string[];
  /** The targets of planned or applying updates. */
  readonly unfinished: readonly string[];
};

/** The newest installed build of each channel: a held update stays, so the next run need not download it again. */
const newestOfEachChannel = (installed: readonly string[]) =>
  installed.filter(
    (version) =>
      !installed.some(
        (other) =>
          channelOfVersion(other) === channelOfVersion(version) &&
          compareVersions(other, version) > 0,
      ),
  );

/**
 * The versions a home keeps: the selection, its rollback target, the tree
 * the selected Node.js runs from (a Desktop install can pin the runtime of
 * an older version), the versions the restore point names, the newest build
 * of each channel, unfinished updates and what this command installed.
 */
export const keepersOf = (input: KeeperInput): Keepers => {
  const weakestFirst: readonly (readonly [readonly string[], string])[] = [
    [input.command, "this command installed it"],
    [input.unfinished, "an unfinished update targets it"],
    [newestOfEachChannel(input.installed), "the newest installed build"],
    [input.restorePoint, "the restore point names it"],
    [input.interpreter, "the selected Node.js runs from it"],
    [input.previous === undefined ? [] : [input.previous], "previous"],
    [[input.current], "selected"],
  ];
  return new Map(
    weakestFirst.flatMap(([versions, reason]) =>
      versions.map((version): [string, string] => [version, reason]),
    ),
  );
};

/** The two versions `.restore-point` names: the one switched from, which a switch back restores to, and the one switched to. */
const restorePointVersions = (layout: ReleaseLayout) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = join(layout.root, LOCAL_RESTORE_POINT);
    if (yield* isSymlink(path)) {
      return yield* Effect.fail(
        refuse(
          `${LOCAL_RESTORE_POINT} is a symbolic link; Maia does not follow links in its home.`,
        ),
      );
    }
    const present = yield* fileSystem
      .exists(path)
      .pipe(Effect.mapError(failedTo(`inspect ${LOCAL_RESTORE_POINT}`)));
    if (!present) return [];
    const values = keyValues(
      yield* fileSystem
        .readFileString(path)
        .pipe(Effect.mapError(failedTo(`read ${LOCAL_RESTORE_POINT}`))),
    );
    return [values.get("release"), values.get("to")].flatMap(
      (version) => version ?? [],
    );
  });

/**
 * True when a running process names the version's tree on its command line:
 * `<home>/versions/<version>`, the path the launcher execs, under any of the
 * home's spellings (as given, or through its links).
 */
const runningFrom = (homes: readonly string[], version: string) =>
  matchingProcesses(
    `(${homes.map(literally).join("|")})/versions/${literally(version)}(/| |$)`,
  ).pipe(Effect.map((ids) => ids.length > 0));

/** Moves the version out of the listing in one rename, then removes its files. */
const removeVersion = (layout: ReleaseLayout, version: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const aside = join(
      layout.versionsDirectory,
      `${REMOVING_PREFIX}${version}-${yield* nonce}`,
    );
    yield* fileSystem
      .rename(versionDirectory(layout, version), aside)
      .pipe(Effect.mapError(failedTo(`move versions/${version} aside`)));
    yield* syncDirectory(layout.versionsDirectory).pipe(
      Effect.andThen(fileSystem.remove(aside, { recursive: true })),
      Effect.ignore,
    );
  });

/** Removes what an earlier clean-up moved aside and could not finish; a failure waits for the next one. */
const sweepRemoved = (layout: ReleaseLayout) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readDirectory(layout.versionsDirectory).pipe(
      Effect.flatMap((names) =>
        Effect.forEach(
          names.filter((name) => name.startsWith(REMOVING_PREFIX)),
          (name) =>
            fileSystem.remove(join(layout.versionsDirectory, name), {
              recursive: true,
            }),
          { discard: true },
        ),
      ),
    ),
  ).pipe(Effect.ignore);

const settleIn =
  (layout: ReleaseLayout, homes: readonly string[]) =>
  (version: string, keep: string | undefined) =>
    Effect.gen(function* () {
      if (keep !== undefined) return { reason: keep, version };
      if (yield* runningFrom(homes, version)) {
        return { reason: "a running process uses it", version };
      }
      yield* removeVersion(layout, version);
      return version;
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed({ reason: `not removed: ${error.message}`, version }),
      ),
    );

const skipped = (reason: string): PruneReport => ({
  kept: [],
  removed: [],
  skipped: `${reason} Nothing was removed.`,
});

/** What the keep rules read from the home: the selection, the installs, the restore point and the unfinished updates. */
const readKeepers = (layout: ReleaseLayout, command: readonly string[]) =>
  Effect.gen(function* () {
    const selection = yield* readSelection(layout);
    if (selection === undefined) return;
    const installed = (yield* listInstalled(layout)).installed.map(
      ({ version }) => version,
    );
    const unfinished = (yield* listUpdates(layout))
      .filter(({ phase }) => phase === "planned" || phase === "applying")
      .map(({ to }) => to);
    const keepers = keepersOf({
      command,
      current: selection.current,
      installed,
      interpreter: managedInstallsOf(
        yield* canonicalPath(selection.interpreter),
      ).map(({ version }) => version),
      ...(selection.previous === undefined
        ? {}
        : { previous: selection.previous }),
      restorePoint: yield* restorePointVersions(layout),
      unfinished,
    });
    return { installed, keepers };
  });

/**
 * Removes every completed install the home does not keep (`keepersOf`) and
 * no running process uses. It reads everything first: when it cannot read
 * the selection, the installs, the restore point or the update records, or
 * the home selects no version, it removes nothing, and a version whose process
 * check fails stays. It runs under the install lock, never fails, and
 * reports what it removed and why each other version stays.
 */
export const pruneVersions = (
  layout: ReleaseLayout,
  command: readonly string[] = [],
) =>
  Effect.gen(function* () {
    yield* sweepRemoved(layout);
    const known = yield* readKeepers(layout, command);
    if (known === undefined) return skipped("No version is selected.");
    const homes = [
      ...new Set([layout.root, yield* canonicalPath(layout.root)]),
    ];
    const settle = settleIn(layout, homes);
    const settled = yield* Effect.forEach(known.installed, (version) =>
      settle(version, known.keepers.get(version)),
    );
    return {
      kept: settled.filter((entry) => typeof entry !== "string"),
      removed: settled.filter((entry) => typeof entry === "string"),
    } satisfies PruneReport;
  }).pipe(Effect.catch((error) => Effect.succeed(skipped(error.message))));
