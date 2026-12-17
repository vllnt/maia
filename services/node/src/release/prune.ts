import { basename, join } from "node:path";

import { Effect, Exit, FileSystem, Option, Random } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import {
  commandLineOf,
  literally,
  matchingProcesses,
} from "./child-process.js";
import {
  channelOfVersion,
  compareVersions,
  refuse,
  type ReleaseLayout,
  type Selection,
} from "./layout.js";

/**
 * A removed version moves under this prefix before its files go, so a crash
 * mid-removal leaves no half version under its own name. No installable
 * version starts with a dot, so the listing of installs never reads one.
 */
export const REMOVING_PREFIX = ".removing-";

const NONCE_LIMIT = 2_147_483_647;

/** What the clean-up after an install, an update or a switch did to the completed installs. */
export type PruneReport = {
  /** The versions and leftovers of earlier removals it tried and failed to remove, with the error. */
  readonly failed: readonly {
    readonly error: string;
    readonly version: string;
  }[];
  readonly kept: readonly {
    readonly reason: string;
    readonly version: string;
  }[];
  readonly removed: readonly string[];
  /** Why the clean-up removed nothing, when the command could not tell what is safe to remove. */
  readonly skipped?: string;
};

/**
 * What the caller reads from the home under the install lock, after it
 * checks that the home and `versions/` are real directories: the selection
 * (none before the first switch), the completed installs, the names of the
 * folders earlier removals left (`.removing-<version>-<nonce>`, no link),
 * the versions the restore point of the last switch names and the targets of
 * updates still running or awaiting confirmation. The caller reads them, so
 * this module stays out of the store's import cycle.
 */
export type HomeFacts = {
  /** The device and inode of the home (""), `versions/` and each install and leftover under it, by the path under the home. */
  readonly identities: ReadonlyMap<string, string | undefined>;
  readonly installed: readonly string[];
  readonly leftovers: readonly string[];
  readonly restorePoint: readonly string[];
  readonly selection?: Selection;
  readonly unfinished: readonly string[];
};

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
  /** The targets of updates still running or awaiting confirmation. */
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
export const keepersOf = (input: KeeperInput): ReadonlyMap<string, string> => {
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

/**
 * What may follow `/versions/<version>` where a command line names that
 * tree: a `/`, a space, a quote, a `:` (a `PATH` list) or the end.
 */
const TREE_END = `[/ "':]`;

/**
 * For each mention of `marker` (followed by `TREE_END` or the end), the
 * paths before it that could start a path: from the start of `text` or after
 * a space, a quote, `=` or `:`. So a home whose path holds spaces counts,
 * and so does one in a quoted argument, a `NAME=<path>` or a `PATH` list.
 */
const pathsBefore = (text: string, marker: string) => {
  const starts = [
    0,
    ...Array.from(text.matchAll(/[\s"':=]/gu), ({ index }) => index + 1),
  ];
  return Array.from(
    text.matchAll(new RegExp(`${literally(marker)}(?=${TREE_END}|$)`, "gu")),
    ({ index: end }) =>
      starts
        .filter((start) => start < end && text[start] === "/")
        .map((start) => text.slice(start, end)),
  );
};

/**
 * True when `text` (a path or a command line) names the tree of `version`
 * in the home whose real path is `home`. Each mention counts on its own:
 * the places before it resolve to their real paths, so a home named through
 * a link counts. A mention none of whose places resolves counts too, since
 * nothing proves its tree belongs to another home.
 */
const namesTreeOf = (home: string, version: string) => (text: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const mentions = pathsBefore(text, `/versions/${version}`);
    const found = yield* Effect.forEach(mentions, (paths) =>
      Effect.map(
        Effect.forEach(paths, (path) =>
          Effect.option(fileSystem.realPath(path)),
        ),
        (real) => {
          const resolved = real.flatMap(Option.toArray);
          return resolved.length === 0 || resolved.includes(home);
        },
      ),
    );
    return found.includes(true);
  });

/**
 * The installed versions whose tree holds the selected Node.js, as written
 * or through its links. A selected Node.js it cannot resolve, a missing one
 * included, fails: a dangling alias, a `..` or an unmounted volume can still
 * lead into a version, so nothing proves which one it needs.
 */
const holdingInterpreter = (
  home: string,
  installed: readonly string[],
  interpreter: string,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const real = yield* fileSystem
      .realPath(interpreter)
      .pipe(
        Effect.mapError((error) =>
          makeNodeRuntimeError(
            "release_failed",
            `Could not resolve the selected Node.js ${interpreter}: ${error.message}`,
          ),
        ),
      );
    const spellings = [interpreter, real];
    return yield* Effect.filter(installed, (version) =>
      Effect.map(
        Effect.forEach(spellings, namesTreeOf(home, version)),
        (found) => found.includes(true),
      ),
    );
  });

/**
 * True when a running process names the version's tree in this home on its
 * command line, the path the launcher execs, under any spelling of the home.
 */
const runningFrom = (home: string, version: string) =>
  matchingProcesses(`${literally(`/versions/${version}`)}(${TREE_END}|$)`).pipe(
    Effect.flatMap((ids) => Effect.forEach(ids, commandLineOf)),
    Effect.flatMap((lines) =>
      Effect.forEach(lines, namesTreeOf(home, version)),
    ),
    Effect.map((found) => found.includes(true)),
  );

/** A folder's device and inode, or nothing when the system does not report the inode. */
const identityOf = (info: FileSystem.File.Info) =>
  Option.isSome(info.ino)
    ? `${String(info.dev)}:${String(info.ino.value)}`
    : undefined;

/**
 * The home a clean-up acts on: its real path, read before its facts; the
 * path the command named it by; and the identity of the home, `versions/`
 * and each entry in it when it read the facts, keyed by the path under
 * the home ("" for the home itself).
 */
type Pinned = {
  readonly home: string;
  readonly identities: ReadonlyMap<string, string | undefined>;
  readonly named: string;
};

const changed = () =>
  Effect.fail(
    refuse(
      "The Maia home, its versions/ or a version in it is a link, is not a folder or changed since its facts were read; Maia does not follow links in its home.",
    ),
  );

/**
 * The device and inode of the folder at `path`, which must be a folder
 * itself, not a link. The one check of an entry in the home, both when the
 * clean-up reads its facts and right before it acts: a matching device and
 * inode is the same folder, whatever path leads to it. Anything else, or an
 * entry it cannot read, fails.
 */
export const verifiedEntry = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) => fileSystem.lstat(path)).pipe(
    Effect.mapError((error) =>
      makeNodeRuntimeError(
        "release_failed",
        `Could not inspect ${basename(path)}: ${error.message}`,
      ),
    ),
    Effect.flatMap((info) => {
      const identity = identityOf(info);
      return info.type === "Directory" && identity !== undefined
        ? Effect.succeed(identity)
        : changed();
    }),
  );

/** Fails unless `verifiedEntry` passes and finds the device and inode the facts read. */
const requireEntry = (path: string, identity: string | undefined) =>
  verifiedEntry(path).pipe(
    Effect.filterOrElse((now) => now === identity, changed),
  );

/**
 * Fails unless the home as the command named it, the home, `versions/` and
 * the entry at `key` are each still the folder it read the facts from: a
 * folder itself with the same device and inode. Right before a rename or
 * removal, so a home, `versions/` or entry swapped during the process
 * checks moves nothing outside the home. An entry it cannot read fails
 * too, and an interruption stops the clean-up.
 */
const requireInHome = (pinned: Pinned, key: string) =>
  Effect.forEach(
    [
      [pinned.named, ""],
      [pinned.home, ""],
      [join(pinned.home, "versions"), "versions"],
      [join(pinned.home, key), key],
    ] as const,
    ([path, entryKey]) => requireEntry(path, pinned.identities.get(entryKey)),
    { discard: true },
  );

/**
 * Moves the version out of the listing in one rename, then removes its
 * files, both by the home's real path. Before the removal the moved folder
 * must still be the version's.
 */
const removeVersion = (pinned: Pinned, version: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const key = join("versions", version);
    yield* requireInHome(pinned, key);
    const suffix = (yield* Random.nextIntBetween(0, NONCE_LIMIT)).toString(16);
    const aside = join(
      pinned.home,
      "versions",
      `${REMOVING_PREFIX}${version}-${suffix}`,
    );
    yield* fileSystem.rename(join(pinned.home, key), aside);
    yield* requireEntry(aside, pinned.identities.get(key));
    yield* fileSystem.remove(aside, { recursive: true });
  });

type Settled =
  | string
  | { readonly error: string; readonly version: string }
  | { readonly reason: string; readonly version: string };

const settleIn =
  (pinned: Pinned) => (version: string, keep: string | undefined) =>
    Effect.gen(function* () {
      if (keep !== undefined) return { reason: keep, version };
      const running = yield* Effect.result(runningFrom(pinned.home, version));
      if (running._tag === "Failure") {
        return { reason: `not removed: ${running.failure.message}`, version };
      }
      if (running.success) {
        return { reason: "a running process uses it", version };
      }
      return yield* removeVersion(pinned, version).pipe(
        Effect.as<Settled>(version),
        Effect.catch((error) =>
          Effect.succeed({ error: error.message, version }),
        ),
      );
    });

/** Removes what an earlier clean-up moved aside and could not finish, by the home's real path; the report names a failure, and the next clean-up tries again. */
const sweepLeftover = (pinned: Pinned) => (name: string) =>
  requireInHome(pinned, join("versions", name)).pipe(
    Effect.andThen(
      FileSystem.FileSystem.use((fileSystem) =>
        fileSystem.remove(join(pinned.home, "versions", name), {
          recursive: true,
        }),
      ),
    ),
    Effect.as<Settled>(name),
    Effect.catch((error) =>
      Effect.succeed({ error: error.message, version: name }),
    ),
  );

/** Sorts what each version and leftover came to; a removed leftover was never an install, so `removed` leaves it out. */
const reportOf = (
  installed: readonly string[],
  settled: readonly Settled[],
): PruneReport => ({
  failed: settled.flatMap((entry) =>
    typeof entry !== "string" && "error" in entry ? [entry] : [],
  ),
  kept: settled.flatMap((entry) =>
    typeof entry !== "string" && "reason" in entry ? [entry] : [],
  ),
  removed: settled.flatMap((entry) =>
    typeof entry === "string" && installed.includes(entry) ? [entry] : [],
  ),
});

const skipped = (reason: string): PruneReport => ({
  failed: [],
  kept: [],
  removed: [],
  skipped: `${reason} Nothing was removed.`,
});

/** The keep rules applied to what the home holds now and the tree of the selected Node.js. */
const keepersIn = (
  input: Omit<HomeFacts, "selection"> & {
    readonly command: readonly string[];
    readonly home: string;
    readonly selection: Selection;
  },
) =>
  Effect.gen(function* () {
    const { current, interpreter, previous } = input.selection;
    return keepersOf({
      command: input.command,
      current,
      installed: input.installed,
      interpreter: yield* holdingInterpreter(
        input.home,
        input.installed,
        interpreter,
      ),
      ...(previous === undefined ? {} : { previous }),
      restorePoint: input.restorePoint,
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
  /** The home as the command named it, when that differs from `layout`; once that name leads elsewhere, each removal fails. */
  readonly named?: ReleaseLayout;
};

/**
 * Removes every completed install the home does not keep (`keepersOf`) and
 * no running process uses, then the leftovers of earlier removals. It reads
 * everything first: when it cannot read the facts (the restore point among
 * them) or the real path of the home, or the home selects no version, it
 * removes nothing, and a version whose process check fails stays. The
 * caller holds the install lock. It never fails; it reports what it
 * removed, what it failed to remove and why each other version stays.
 */
export const pruneVersions = (layout: ReleaseLayout, input: PruneInput) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const home = yield* fileSystem.realPath(layout.root);
    const facts = yield* input.facts;
    const { identities, installed, leftovers, selection } = facts;
    if (selection === undefined) return skipped("No version is selected.");
    const keepers = yield* keepersIn({
      ...facts,
      command: input.command,
      home,
      selection,
    });
    const pinned: Pinned = {
      home,
      identities,
      named: (input.named ?? layout).root,
    };
    const settle = settleIn(pinned);
    const settled = [
      ...(yield* Effect.forEach(installed, (version) =>
        settle(version, keepers.get(version)),
      )),
      ...(yield* Effect.forEach(leftovers, sweepLeftover(pinned))),
    ];
    return reportOf(installed, settled);
  }).pipe(Effect.catch((error) => Effect.succeed(skipped(error.message))));

/**
 * Runs `attempt` and then the clean-up, whatever its outcome: a result gains
 * the report, and a failure or an interruption still removes what the home
 * no longer keeps, so a home whose updates keep failing does not fill up.
 * The caller holds the install lock around both.
 */
export const prunedAfter =
  <TResult extends object>(
    layout: ReleaseLayout,
    input: {
      readonly command: (result: TResult) => readonly string[];
      readonly facts: PruneInput["facts"];
      readonly named?: ReleaseLayout;
    },
  ) =>
  <TError, TServices>(attempt: Effect.Effect<TResult, TError, TServices>) =>
    attempt.pipe(
      Effect.onExit((exit) =>
        Exit.isSuccess(exit)
          ? Effect.void
          : pruneVersions(layout, {
              command: [],
              facts: input.facts,
              named: input.named,
            }),
      ),
      Effect.flatMap((result) =>
        Effect.map(
          pruneVersions(layout, {
            command: input.command(result),
            facts: input.facts,
            named: input.named,
          }),
          (pruned) => ({ ...result, pruned }),
        ),
      ),
    );
