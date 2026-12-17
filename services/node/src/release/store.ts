import { basename, dirname, join } from "node:path";

import {
  DateTime,
  Effect,
  FileSystem,
  Option,
  type PlatformError,
  Predicate,
  Random,
} from "effect";

import { keyValues, LOCAL_RESTORE_POINT } from "../remote/host/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { acquireProcessOwnedLock } from "../runtime/index.js";
import { readSoleRegularFile } from "../session/worktree/files/index.js";

import {
  compareVersions,
  decodeSelection,
  homeOf,
  installableVersion,
  layoutOf,
  refuse,
  RELEASE_MANIFEST,
  type ReleaseLayout,
  type Selection,
  versionDirectory,
} from "./layout.js";
import { type HomeFacts, REMOVING_PREFIX, verifiedEntry } from "./prune.js";
import { decodeInstallRecord, type InstallRecord } from "./records.js";

export const STAGING_PREFIX = ".staging-";
export const JOURNAL_FILE = ".maia-journal.json";
export const INSTALL_RECORD_FILE = ".maia-installed.json";
const TEMPORARY_MARKER = ".new-";

const NONCE_LIMIT = 2_147_483_647;

/** A random lowercase hex string of letters and digits, safe in a file name. */
export const nonce = Random.nextIntBetween(0, NONCE_LIMIT).pipe(
  Effect.map((value) => value.toString(16)),
);

/**
 * True for a string `nonce` can produce: an integer up to the limit, in
 * lowercase hex with no leading zero.
 */
const isNonce = (text: string): boolean =>
  /^(?:0|[1-9a-f][0-9a-f]*)$/u.test(text) &&
  Number.parseInt(text, 16) <= NONCE_LIMIT;

/** A file-system failure, named by what the release code was doing. */
export const failedTo =
  (what: string) =>
  (error: PlatformError.PlatformError): NodeRuntimeError =>
    makeNodeRuntimeError(
      "release_failed",
      `Could not ${what}: ${error.message}`,
    );

const hasCode = Predicate.hasProperty("code");

/** True when a failed `readlink` means nothing is there or the entry is not a link. */
const isNoLink = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "NotFound" ||
  (hasCode(error.reason.cause) && error.reason.cause.code === "EINVAL");

const readsAsLink = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readLink(path).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        isNoLink(error) ? Effect.succeed(false) : Effect.fail(error),
      ),
    ),
  );

/**
 * True for a symbolic link. A stat follows links, so this reads the link
 * itself to tell. Any other failure to read it fails: an unreadable entry
 * never passes for one that is not a link.
 */
export const isSymlink = (path: string) =>
  readsAsLink(path).pipe(
    Effect.mapError(failedTo(`tell whether ${path} is a link`)),
  );

/** The most a record Maia reads in its home holds. */
const HOME_FILE_BYTES = 65_536;

/**
 * The text of a record in the Maia home, or nothing when none is there. It
 * opens the file once, never through a link, judges the open file and reads
 * from it alone: a link, anything but a regular file, a file another hard
 * link names or one over 64 KiB fails, named by `label`.
 */
export const homeFileText = (path: string, label: string) =>
  readSoleRegularFile(path, HOME_FILE_BYTES).pipe(
    Effect.mapError((error) =>
      refuse(
        `${label} cannot be read safely: ${error.message} Maia reads only a regular file with one name and never follows a link in its home.`,
      ),
    ),
    Effect.map((bytes) =>
      Option.getOrUndefined(
        Option.map(bytes, (read) => Buffer.from(read).toString("utf8")),
      ),
    ),
  );

const resolved = (
  path: string,
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem> =>
  FileSystem.FileSystem.use((fileSystem) => fileSystem.realPath(path)).pipe(
    Effect.catch((error) =>
      error.reason._tag !== "NotFound" || dirname(path) === path
        ? Effect.fail(error)
        : readsAsLink(path).pipe(
            Effect.flatMap((dangling) =>
              dangling
                ? Effect.fail(error)
                : resolved(dirname(path)).pipe(
                    Effect.map((parent) => join(parent, basename(path))),
                  ),
            ),
          ),
    ),
  );

/**
 * The real path of a place that may not exist yet: the part that exists
 * resolves through its links and the missing part stays as written. A link
 * that leads nowhere, or any other failure, fails, so two places never pass
 * for one because their names match.
 */
export const canonicalPath = (path: string) =>
  resolved(path).pipe(Effect.mapError(failedTo(`resolve ${path}`)));

type DirectoryRule = { readonly label: string; readonly privateMode: boolean };

const requireDirectory = (path: string, rule: DirectoryRule) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    if (yield* isSymlink(path)) {
      return yield* Effect.fail(
        refuse(
          `${rule.label} is a symbolic link; Maia does not follow links in its home.`,
        ),
      );
    }
    const info = yield* fileSystem
      .stat(path)
      .pipe(Effect.mapError(failedTo(`inspect ${rule.label}`)));
    const owner = Option.getOrUndefined(info.uid);
    const own = typeof process.getuid === "function" ? process.getuid() : owner;
    if (info.type !== "Directory" || owner !== own) {
      return yield* Effect.fail(
        refuse(`${rule.label} is not a directory owned by the current user.`),
      );
    }
    if (rule.privateMode && (info.mode & 0o077) !== 0) {
      return yield* Effect.fail(
        refuse(
          `${rule.label} must be private to its owner; run chmod 700 on it.`,
        ),
      );
    }
  });

/** Opens a file or a folder to read it and flushes it. */
export const syncDirectory = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    Effect.scoped(
      fileSystem
        .open(path, { flag: "r" })
        .pipe(Effect.flatMap((file) => file.sync)),
    ),
  );

/**
 * Creates a private directory and any missing parent, then flushes each
 * parent, so a power loss cannot leave a child whose name never reached disk.
 */
export const makeDurableDirectory = (
  path: string,
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const parent = dirname(path);
    if (!(yield* fileSystem.exists(parent))) {
      yield* makeDurableDirectory(parent);
    }
    yield* fileSystem.makeDirectory(path, { mode: 0o700 });
    yield* syncDirectory(parent);
  });

/**
 * Makes a private directory when none exists, then requires a directory of
 * this user that is no link and, when asked, private.
 */
export const ensureDirectory = (path: string, rule: DirectoryRule) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    if (
      !(yield* fileSystem
        .exists(path)
        .pipe(Effect.mapError(failedTo(`inspect ${rule.label}`))))
    ) {
      yield* makeDurableDirectory(path).pipe(
        Effect.mapError(failedTo(`create ${rule.label}`)),
      );
    }
    yield* requireDirectory(path, rule);
  });

/**
 * Makes the home usable: the root, `versions/` and `locks/` exist, belong to
 * this user and are links to nothing. A new root is mode 0700; an existing
 * one must already be private. Nothing in an existing directory changes.
 */
export const ensureHome = (layout: ReleaseLayout) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    if (
      !(yield* fileSystem
        .exists(layout.root)
        .pipe(Effect.mapError(failedTo("inspect the Maia home"))))
    ) {
      yield* makeDurableDirectory(layout.root).pipe(
        Effect.mapError(failedTo("create the Maia home")),
      );
    }
    yield* requireDirectory(layout.root, {
      label: "The Maia home",
      privateMode: true,
    });
    yield* ensureDirectory(layout.versionsDirectory, {
      label: "versions/",
      privateMode: true,
    });
    yield* ensureDirectory(layout.locksDirectory, {
      label: "locks/",
      privateMode: true,
    });
  });

/**
 * Makes the home usable and names it by its real path, so the checks of
 * recovery and what it removes name the same directory.
 */
export const resolveHome = (layout: ReleaseLayout) =>
  ensureHome(layout).pipe(
    Effect.andThen(
      FileSystem.FileSystem.use((fileSystem) =>
        fileSystem.realPath(layout.root),
      ).pipe(Effect.mapError(failedTo("resolve the Maia home"))),
    ),
    Effect.map(layoutOf),
  );

/**
 * Runs `body` holding the home's install lock, which serializes installs,
 * switches and recovery. A live holder gives a retryable refusal; the lock
 * recovers the claim of a dead holder.
 */
export const withInstallLock = <TSuccess, TError, TServices>(
  layout: ReleaseLayout,
  body: Effect.Effect<TSuccess, TError, TServices>,
) =>
  Effect.acquireUseRelease(
    Effect.gen(function* () {
      const startedAt = DateTime.formatIso(yield* DateTime.now);
      return yield* acquireProcessOwnedLock(layout.installLock, {
        instanceId: `${String(process.pid)}-${yield* nonce}`,
        pid: process.pid,
        startedAt,
      }).pipe(
        Effect.mapError((error) =>
          error.code === "already_running"
            ? refuse(
                "Another maia-node release command holds the install lock; try again when it finishes.",
                true,
              )
            : error,
        ),
      );
    }),
    () => body,
    (lock) => lock.release.pipe(Effect.ignore),
  );

/** The selection `current` holds, or nothing before the first `release use`. */
export const readSelection = (layout: ReleaseLayout) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    if (yield* isSymlink(layout.pointer)) {
      return yield* Effect.fail(
        refuse(
          "The selected-version file is a symbolic link; Maia does not follow links in its home.",
        ),
      );
    }
    if (
      !(yield* fileSystem
        .exists(layout.pointer)
        .pipe(Effect.mapError(failedTo("inspect the selected version"))))
    ) {
      return;
    }
    const text = yield* fileSystem
      .readFileString(layout.pointer)
      .pipe(Effect.mapError(failedTo("read the selected version")));
    return yield* decodeSelection(text);
  });

/** What lives at a path. The link check comes first: a stat would follow a link out of the tree. */
const kindOf = (path: string) =>
  Effect.gen(function* () {
    if (yield* readsAsLink(path)) return "Link";
    return (yield* FileSystem.FileSystem.use((fileSystem) =>
      fileSystem.stat(path),
    )).type;
  });

const childrenOf = (folders: readonly string[]) =>
  FileSystem.FileSystem.use((fileSystem) =>
    Effect.forEach(
      folders,
      (folder) =>
        fileSystem
          .readDirectory(folder)
          .pipe(Effect.map((names) => names.map((name) => join(folder, name)))),
      { concurrency: 32 },
    ),
  ).pipe(Effect.map((lists) => lists.flat()));

/**
 * The files and folders below `folders`, found level by level. The walk lists
 * and inspects each folder itself: one recursive listing drops a folder it
 * cannot stat without a word, and enters the folder a link points to. A link
 * holds no data of its own (the flush of its folder covers it), so the walk
 * neither enters nor returns it, nor anything that is no file or folder. A
 * failed listing or stat stops the walk.
 */
const entriesBelow = (
  folders: readonly string[],
): Effect.Effect<
  readonly string[],
  PlatformError.PlatformError,
  FileSystem.FileSystem
> =>
  folders.length === 0
    ? Effect.succeed([])
    : Effect.gen(function* () {
        const found = yield* Effect.forEach(
          yield* childrenOf(folders),
          (path) => kindOf(path).pipe(Effect.map((kind) => ({ kind, path }))),
          { concurrency: 32 },
        );
        const entries = found.filter(
          ({ kind }) => kind === "File" || kind === "Directory",
        );
        const below = yield* entriesBelow(
          entries
            .filter(({ kind }) => kind === "Directory")
            .map(({ path }) => path),
        );
        return [...entries.map(({ path }) => path), ...below];
      });

/**
 * Flushes every file and directory under `root`, `root` included. A tree that
 * pnpm wrote reaches disk once a flush asks for it, and the rename that
 * publishes a version must not outrun its contents. An entry it cannot
 * inspect fails the flush: a tree it did not examine is not durable.
 */
export const syncTree = (root: string) =>
  entriesBelow([root]).pipe(
    Effect.flatMap((entries) =>
      Effect.forEach([root, ...entries], (path) => syncDirectory(path), {
        concurrency: 32,
        discard: true,
      }),
    ),
    Effect.mapError(failedTo("flush the installed tree")),
  );

/**
 * Replaces `path` with `content` in one rename. The new file gets a fresh name
 * beside it (the write fails on a name in use), then a flush, the rename over
 * `path` and a flush of the directory. A reader sees the whole old file or the
 * whole new one, never a mix.
 */
export const replaceAtomically = (
  path: string,
  content: string,
  mode: number,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const temporary = `${path}${TEMPORARY_MARKER}${yield* nonce}`;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fileSystem.open(temporary, { flag: "wx", mode });
        yield* file.writeAll(Buffer.from(content, "utf8"));
        yield* file.sync;
      }),
    );
    yield* fileSystem.rename(temporary, path);
    yield* syncDirectory(dirname(path));
  }).pipe(Effect.mapError(failedTo(`write ${path}`)));

/**
 * True for a name `replaceAtomically` generates for `base`: the marker and a
 * nonce. Any other suffix, even a similar one, belongs to someone else.
 */
export const isTemporaryOf = (base: string, name: string): boolean =>
  name.startsWith(`${base}${TEMPORARY_MARKER}`) &&
  isNonce(name.slice(base.length + TEMPORARY_MARKER.length));

const removeFile = (path: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const info = yield* fileSystem.stat(path).pipe(Effect.option);
    if (
      Option.contains(
        Option.map(info, (found) => found.type),
        "File",
      )
    ) {
      yield* fileSystem.remove(path, { force: true });
    }
  });

/** Removes the files a crashed `replaceAtomically` left beside `path`, and no other name. */
export const sweepTemporaries = (path: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = dirname(path);
    const base = path.slice(directory.length + 1);
    const names = yield* fileSystem.readDirectory(directory);
    yield* Effect.forEach(
      names.filter((name) => isTemporaryOf(base, name)),
      (name) => removeFile(join(directory, name)),
      { discard: true },
    );
  }).pipe(
    Effect.mapError(failedTo("remove leftovers of an interrupted write")),
  );

const requireRecordFile = (directory: string, version: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const recordPath = join(directory, INSTALL_RECORD_FILE);
    if (
      (yield* isSymlink(recordPath)) ||
      !(yield* fileSystem
        .exists(recordPath)
        .pipe(Effect.mapError(failedTo("inspect an install record"))))
    ) {
      return yield* Effect.fail(
        refuse(
          `versions/${version} has no install record; maia-node did not complete it. Move it away and install again.`,
        ),
      );
    }
    return recordPath;
  });

/**
 * The completion record of an installed version, or nothing when no such
 * directory exists. A directory without a valid record does not come from a
 * Maia install, so this refuses it and neither uses nor removes it.
 */
export const readInstalled = (layout: ReleaseLayout, version: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = versionDirectory(layout, version);
    const present = yield* fileSystem
      .exists(directory)
      .pipe(Effect.mapError(failedTo("inspect installed versions")));
    if (!present) return;
    yield* requireDirectory(directory, {
      label: `versions/${version}`,
      privateMode: false,
    });
    const record = yield* fileSystem
      .readFileString(yield* requireRecordFile(directory, version))
      .pipe(
        Effect.mapError(failedTo("read an install record")),
        Effect.flatMap(decodeInstallRecord),
      );
    if (record.version !== version) {
      return yield* Effect.fail(
        refuse(
          `The install record in versions/${version} names another version.`,
        ),
      );
    }
    return record;
  });

const OVERRIDE = "pass --release <maia-node.release.json>";

/**
 * The release manifest of the version this program runs, where the release
 * store installed it: what an install takes when its command names no
 * manifest. It reads this machine's store alone and downloads nothing. A
 * build that is not a release, or a version the store does not hold, fails
 * with what to type.
 */
export const installedReleaseManifest = (input: {
  readonly home?: string;
  readonly version: string;
}): Effect.Effect<string, NodeRuntimeError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const version = yield* installableVersion(input.version).pipe(
      Effect.mapError(() =>
        refuse(
          `This build (${input.version}) is not a release, so no release can be the default: ${OVERRIDE}.`,
        ),
      ),
    );
    const layout = layoutOf(yield* homeOf(input.home));
    const record = yield* readInstalled(layout, version);
    if (record === undefined) {
      return yield* Effect.fail(
        refuse(
          `Release ${version} is not installed on this machine: run 'maia-node release install ${version}', or ${OVERRIDE}.`,
        ),
      );
    }
    return join(versionDirectory(layout, version), RELEASE_MANIFEST);
  });

export type InstalledVersions = {
  readonly incomplete: readonly string[];
  readonly installed: readonly InstallRecord[];
};

/** Every completed install, oldest first, and the staging directories left behind. */
export const listInstalled = (layout: ReleaseLayout) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const names = yield* fileSystem
      .readDirectory(layout.versionsDirectory)
      .pipe(Effect.mapError(failedTo("list installed versions")));
    const incomplete = names
      .filter((name) => name.startsWith(STAGING_PREFIX))
      .toSorted();
    const versions = yield* Effect.forEach(
      names.filter((name) => !name.startsWith(STAGING_PREFIX)),
      (name) => installableVersion(name).pipe(Effect.option),
    );
    const records = yield* Effect.forEach(
      versions.flatMap((version) =>
        Option.isSome(version) ? [version.value] : [],
      ),
      (version) => readInstalled(layout, version),
    );
    const installed = records
      .flatMap((record) => (record === undefined ? [] : [record]))
      .toSorted((left, right) => compareVersions(left.version, right.version));
    return { incomplete, installed } satisfies InstalledVersions;
  });

export type ReleaseStatus = InstalledVersions & {
  readonly selection?: Selection;
};

/** Reads the home without changing it: the completed installs and the selection. */
export const readStatus = (layout: ReleaseLayout) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const present = yield* fileSystem
      .exists(layout.root)
      .pipe(Effect.mapError(failedTo("inspect the Maia home")));
    if (!present) {
      return { incomplete: [], installed: [] } satisfies ReleaseStatus;
    }
    yield* requireDirectory(layout.root, {
      label: "The Maia home",
      privateMode: true,
    });
    const selection = yield* readSelection(layout);
    const hasVersions = yield* fileSystem
      .exists(layout.versionsDirectory)
      .pipe(Effect.mapError(failedTo("inspect installed versions")));
    const found = hasVersions
      ? yield* listInstalled(layout)
      : { incomplete: [], installed: [] };
    return {
      ...found,
      ...(selection === undefined ? {} : { selection }),
    } satisfies ReleaseStatus;
  });

/** Lists the update records; the caller passes it in, so this module keeps out of the record's import cycle. */
export type UpdateLister = (layout: ReleaseLayout) => Effect.Effect<
  readonly {
    readonly expiresAt: string;
    readonly phase: string;
    readonly to: string;
  }[],
  NodeRuntimeError,
  FileSystem.FileSystem
>;

/** True for a folder name a removal of an installed version gives: the prefix, the version and a nonce. */
const isRemovalName = (name: string) =>
  Effect.gen(function* () {
    if (!name.startsWith(REMOVING_PREFIX)) return false;
    const rest = name.slice(REMOVING_PREFIX.length);
    const dash = rest.lastIndexOf("-");
    if (!isNonce(rest.slice(dash + 1))) return false;
    return Option.isSome(
      yield* Effect.option(installableVersion(rest.slice(0, dash))),
    );
  });

/** The folders earlier removals left in `versions/`: a removal's name and a real directory, never a link. */
const leftoversIn = (layout: ReleaseLayout) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const names = yield* fileSystem
      .readDirectory(layout.versionsDirectory)
      .pipe(Effect.mapError(failedTo("list installed versions")));
    return yield* Effect.filter(names, (name) =>
      Effect.gen(function* () {
        const path = join(layout.versionsDirectory, name);
        if (!(yield* isRemovalName(name)) || (yield* isSymlink(path))) {
          return false;
        }
        const info = yield* fileSystem
          .stat(path)
          .pipe(Effect.mapError(failedTo(`inspect ${name}`)));
        return info.type === "Directory";
      }),
    );
  });

/** A restore point the clean-up cannot trust: it removes nothing. */
const unreadableRestorePoint = (why: string) =>
  Effect.fail(refuse(`The restore point ${LOCAL_RESTORE_POINT} ${why}.`));

/** The text of `.restore-point`, or nothing before the first switch, read as `homeFileText` reads. */
const restorePointText = (path: string) =>
  homeFileText(path, `The restore point ${LOCAL_RESTORE_POINT}`);

/**
 * Why the `release=` and `to=` lines of a restore point disagree with the
 * restore script, which reads the first exact lowercase one of each: a key
 * spelled another way, or one given twice. Nothing when they agree.
 */
const keyProblemIn = (lines: readonly string[]) => {
  const keyed = lines.filter((line) =>
    /^\s*(?:release|to)\s*=/iu.test(line.normalize("NFKC")),
  );
  if (keyed.some((line) => !/^(?:release|to)=/u.test(line))) {
    return "spells release= or to= another way";
  }
  return ["release=", "to="].some(
    (key) => keyed.filter((line) => line.startsWith(key)).length > 1,
  )
    ? "names a release twice"
    : undefined;
};

/**
 * The versions `.restore-point` names: the one switched from (none before
 * the first switch), which a switch back restores to, and the one switched
 * to. A file without its `end` line, with a `release=` or `to=` line other
 * than once or spelled another way (another case, spaces or a lookalike
 * letter), or naming something that is not an installable version
 * fails, as `restorePointText` does: the restore script reads the first
 * line of each, and this reader would read the last.
 */
const restorePointIn = (layout: ReleaseLayout) =>
  Effect.gen(function* () {
    const text = yield* restorePointText(
      join(layout.root, LOCAL_RESTORE_POINT),
    );
    if (text === undefined) return [];
    const lines = text.split("\n");
    const values = keyValues(text);
    const release = values.get("release");
    if (!lines.includes("end") || release === undefined) {
      return yield* unreadableRestorePoint("is incomplete");
    }
    const problem = keyProblemIn(lines);
    if (problem !== undefined) return yield* unreadableRestorePoint(problem);
    return yield* Effect.forEach(
      [...(release === "" ? [] : [release]), values.get("to") ?? ""],
      (version) =>
        installableVersion(version).pipe(
          Effect.catch(() =>
            unreadableRestorePoint("names something that is not a version"),
          ),
        ),
    );
  });

/**
 * The targets of updates still running or awaiting a confirmation that has
 * not expired. A link for `updates/` or an expiry it cannot read fails.
 */
const unfinishedIn = (layout: ReleaseLayout, list: UpdateLister) =>
  Effect.gen(function* () {
    if (yield* isSymlink(layout.updatesDirectory)) {
      return yield* Effect.fail(
        refuse(
          "updates/ is a symbolic link; Maia does not follow links in its home.",
        ),
      );
    }
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const records = yield* list(layout);
    return yield* Effect.forEach(records, ({ expiresAt, phase, to }) => {
      if (phase === "applying") return Effect.succeed([to]);
      if (phase !== "planned") return Effect.succeed([]);
      return Option.match(DateTime.make(expiresAt), {
        onNone: () =>
          Effect.fail(refuse("An update record has an unreadable expiry.")),
        onSome: (at) =>
          Effect.succeed(DateTime.toEpochMillis(at) > now ? [to] : []),
      });
    }).pipe(Effect.map((targets) => targets.flat()));
  });

/**
 * The device and inode of the home, `versions/` and each named entry in it,
 * keyed by the path under the home; each must be a folder itself, not a
 * link (`verifiedEntry`).
 */
const identitiesIn = (layout: ReleaseLayout, names: readonly string[]) =>
  Effect.forEach(
    ["", "versions", ...names.map((name) => join("versions", name))],
    (key) =>
      verifiedEntry(join(layout.root, key)).pipe(
        Effect.map((identity) => [key, identity] as const),
      ),
  ).pipe(Effect.map((entries) => new Map(entries)));

/**
 * What a clean-up of installed versions reads, under the install lock, once
 * the home and `versions/` prove real private directories: the selection,
 * the completed installs, the leftovers of earlier removals, the versions
 * the restore point names and the updates still running or awaiting a
 * confirmation that has not expired.
 */
export const homeFacts = (layout: ReleaseLayout, list: UpdateLister) =>
  Effect.gen(function* () {
    yield* requireDirectory(layout.root, {
      label: "The Maia home",
      privateMode: true,
    });
    yield* requireDirectory(layout.versionsDirectory, {
      label: "versions/",
      privateMode: true,
    });
    const selection = yield* readSelection(layout);
    const { installed } = yield* listInstalled(layout);
    const versions = installed.map(({ version }) => version);
    const leftovers = yield* leftoversIn(layout);
    return {
      identities: yield* identitiesIn(layout, [...versions, ...leftovers]),
      installed: versions,
      leftovers,
      restorePoint: yield* restorePointIn(layout),
      ...(selection === undefined ? {} : { selection }),
      unfinished: yield* unfinishedIn(layout, list),
    } satisfies HomeFacts;
  });
