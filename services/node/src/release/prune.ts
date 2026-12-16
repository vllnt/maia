import { join } from "node:path";

import { Effect, FileSystem, Random } from "effect";

import { keyValues, LOCAL_RESTORE_POINT } from "../remote/host/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";

import { literally, matchingProcesses } from "./child-process.js";
import {
  channelOfVersion,
  compareVersions,
  type ReleaseLayout,
  type Selection,
  versionDirectory,
} from "./layout.js";

/**
 * A removed version moves under this prefix before its files go, so a crash
 * mid-removal leaves no half version under its own name. No installable
 * version starts with a dot, so the listing of installs never reads one.
 */
export const REMOVING_PREFIX = ".removing-";

const NONCE_LIMIT = 2_147_483_647;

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

/**
 * What the caller reads from the home under the install lock: the selection
 * (none before the first switch), the completed installs and the targets of
 * planned or applying updates. The caller reads them, so this module stays
 * out of the store's import cycle.
 */
export type HomeFacts = {
  readonly installed: readonly string[];
  readonly selection?: Selection;
  readonly unfinished: readonly string[];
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
    if (!(yield* fileSystem.exists(path))) return [];
    const values = keyValues(yield* fileSystem.readFileString(path));
    return [values.get("release"), values.get("to")].flatMap(
      (version) => version ?? [],
    );
  });

/** Each spelling of a path: as given and through its links. */
const spellingsOf = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) => fileSystem.realPath(path)).pipe(
    Effect.map((real) => [...new Set([path, real])]),
  );

/** The installed versions whose tree holds the selected Node.js, under any spelling of the home. */
const holdingInterpreter = (
  installed: readonly string[],
  homes: readonly string[],
  interpreters: readonly string[],
) =>
  installed.filter((version) =>
    homes.some((home) =>
      interpreters.some((interpreter) =>
        interpreter.startsWith(`${home}/versions/${version}/`),
      ),
    ),
  );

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
    const suffix = (yield* Random.nextIntBetween(0, NONCE_LIMIT)).toString(16);
    const aside = join(
      layout.versionsDirectory,
      `${REMOVING_PREFIX}${version}-${suffix}`,
    );
    yield* fileSystem.rename(versionDirectory(layout, version), aside);
    yield* fileSystem.remove(aside, { recursive: true }).pipe(Effect.ignore);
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

/** The keep rules applied to what the home holds now, its restore point and the tree of the selected Node.js. */
const keepersIn = (
  layout: ReleaseLayout,
  input: Omit<HomeFacts, "selection"> & {
    readonly command: readonly string[];
    readonly homes: readonly string[];
    readonly selection: Selection;
  },
) =>
  Effect.gen(function* () {
    const { current, interpreter, previous } = input.selection;
    return keepersOf({
      command: input.command,
      current,
      installed: input.installed,
      interpreter: holdingInterpreter(
        input.installed,
        input.homes,
        yield* spellingsOf(interpreter),
      ),
      ...(previous === undefined ? {} : { previous }),
      restorePoint: yield* restorePointVersions(layout),
      unfinished: input.unfinished,
    });
  });

export type PruneInput = {
  /** The versions this command installed or targets. */
  readonly command: readonly string[];
  readonly facts: Effect.Effect<
    HomeFacts,
    NodeRuntimeError,
    FileSystem.FileSystem
  >;
};

/**
 * Removes every completed install the home does not keep (`keepersOf`) and
 * no running process uses. It reads everything first: when it cannot read
 * the facts, the restore point or a spelling of the home, or the home selects
 * no version, it removes nothing, and a version whose process check fails
 * stays. The caller holds the install lock. It never fails and reports what
 * it removed and why each other version stays.
 */
export const pruneVersions = (layout: ReleaseLayout, input: PruneInput) =>
  Effect.gen(function* () {
    yield* sweepRemoved(layout);
    const facts = yield* input.facts;
    const { installed, selection } = facts;
    if (selection === undefined) return skipped("No version is selected.");
    const homes = yield* spellingsOf(layout.root);
    const keepers = yield* keepersIn(layout, {
      ...facts,
      command: input.command,
      homes,
      selection,
    });
    const settle = settleIn(layout, homes);
    const settled = yield* Effect.forEach(installed, (version) =>
      settle(version, keepers.get(version)),
    );
    return {
      kept: settled.filter((entry) => typeof entry !== "string"),
      removed: settled.filter((entry) => typeof entry === "string"),
    } satisfies PruneReport;
  }).pipe(Effect.catch((error) => Effect.succeed(skipped(error.message))));
