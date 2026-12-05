import { join } from "node:path";

import { Clock, Effect, FileSystem, Option, Ref } from "effect";

import { type DiscoveredRepository, readRepository } from "./git-metadata.js";

/** The bounds of one discovery: its depth, folder count, children per folder, time and repository count. */
export type ScanLimits = {
  readonly concurrency: number;
  readonly deadlineMilliseconds: number;
  readonly maximumChildren: number;
  readonly maximumDepth: number;
  readonly maximumFolders: number;
  readonly maximumRepositories: number;
};

/**
 * Depth 4 reaches `$HOME/code/team/group/repository`; 20,000 folders and
 * 3 seconds keep one look short on a large disk; 1,000 children bound
 * what one folder costs, since the scan checks the time between folders;
 * 500 is the protocol's bound on an answer.
 */
export const DEFAULT_SCAN_LIMITS: ScanLimits = {
  concurrency: 16,
  deadlineMilliseconds: 3000,
  maximumChildren: 1000,
  maximumDepth: 4,
  maximumFolders: 20_000,
  maximumRepositories: 500,
};

/**
 * Folders the scan never enters: package installs and the system's own
 * folders, where a repository is a dependency, not the person's work. The
 * scan skips a name that starts with a dot (caches, tool state) too.
 */
const SKIPPED_NAMES = new Set([
  "Applications",
  "Library",
  "node_modules",
  "vendor",
]);

const entered = (name: string): boolean =>
  !name.startsWith(".") && !SKIPPED_NAMES.has(name);

/** What one scan shares across its roots: the bounds it spent and what it found. */
export type ScanState = {
  readonly folders: Ref.Ref<number>;
  readonly found: Ref.Ref<readonly DiscoveredRepository[]>;
  readonly limited: Ref.Ref<boolean>;
  readonly startedAt: number;
};

export const makeScanState = Effect.gen(function* () {
  return {
    folders: yield* Ref.make(0),
    found: yield* Ref.make<readonly DiscoveredRepository[]>([]),
    limited: yield* Ref.make(false),
    startedAt: yield* Clock.currentTimeMillis,
  } satisfies ScanState;
});

/** One walk of a root: its device, the Node's user, and the shared bounds. */
type Walk = {
  readonly device: number;
  readonly limits: ScanLimits;
  readonly state: ScanState;
  readonly user?: number;
};

/** Whether the scan spent a bound; spending one marks it limited. */
const spent = ({ limits, state }: Walk) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const folders = yield* Ref.get(state.folders);
    const found = yield* Ref.get(state.found);
    const over =
      now - state.startedAt >= limits.deadlineMilliseconds ||
      folders >= limits.maximumFolders ||
      found.length >= limits.maximumRepositories;
    if (over) yield* Ref.set(state.limited, true);
    return over;
  });

type Folder = { readonly depth: number; readonly path: string };

/**
 * A folder the scan may enter: a real folder (no link, so the scan never
 * leaves the root through one), on the root's device (no mounted disk),
 * owned by the Node's user. Any failure reads as "no".
 */
const enterable = (path: string, { device, user }: Walk) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type !== "Directory" || Number(info.dev) !== device) return false;
    if (user !== undefined && Option.getOrUndefined(info.uid) !== user)
      return false;
    return (yield* fs.realPath(path)) === path;
  }).pipe(Effect.orElseSucceed(() => false));

/** Adds the repository at `folder` when its `.git` is a real folder; a linked worktree's `.git` file names no repository of its own. */
const record = (folder: string, walk: Walk) =>
  Effect.gen(function* () {
    if (!(yield* enterable(join(folder, ".git"), walk))) return;
    const repository = yield* readRepository(folder);
    yield* Ref.update(walk.state.found, (found) => [...found, repository]);
  });

/**
 * The children of a folder the scan looks at: the ones it may enter, by
 * name, cut to the bound; a cut marks the answer limited.
 */
const childrenOf = (folder: Folder, names: readonly string[], walk: Walk) =>
  Effect.gen(function* () {
    const named = names.filter(entered).toSorted();
    const { maximumChildren } = walk.limits;
    if (named.length > maximumChildren)
      yield* Ref.set(walk.state.limited, true);
    return named
      .slice(0, maximumChildren)
      .map((name) => join(folder.path, name));
  });

/**
 * Looks in one folder. The scan keeps a repository and does not enter it
 * (its folders are its own); otherwise it answers the children to enter.
 */
const visit = (folder: Folder, walk: Walk) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (yield* spent(walk)) return [];
    yield* Ref.update(walk.state.folders, (count) => count + 1);
    const names = yield* fs
      .readDirectory(folder.path)
      .pipe(Effect.orElseSucceed((): readonly string[] => []));
    if (names.includes(".git")) {
      yield* record(folder.path, walk);
      return [];
    }
    if (folder.depth >= walk.limits.maximumDepth) return [];
    const children = yield* Effect.filter(
      yield* childrenOf(folder, names, walk),
      (path) => enterable(path, walk),
      { concurrency: walk.limits.concurrency },
    );
    return children.map((path) => ({ depth: folder.depth + 1, path }));
  });

const walkLevels = (
  level: readonly Folder[],
  walk: Walk,
): Effect.Effect<boolean, never, FileSystem.FileSystem> =>
  level.length === 0
    ? Effect.map(Ref.get(walk.state.limited), (limited) => !limited)
    : Effect.forEach(level, (folder) => visit(folder, walk), {
        concurrency: walk.limits.concurrency,
      }).pipe(Effect.flatMap((next) => walkLevels(next.flat(), walk)));

/**
 * Walks one real root folder breadth first, level by level, until it runs
 * out of folders or spends a bound. It answers whether it walked the root
 * whole.
 */
export const scanRoot = (
  root: string,
  state: ScanState,
  limits: ScanLimits = DEFAULT_SCAN_LIMITS,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(root).pipe(Effect.option);
    if (Option.isNone(info)) return false;
    return yield* walkLevels([{ depth: 0, path: root }], {
      device: Number(info.value.dev),
      limits,
      state,
      ...(process.getuid === undefined ? {} : { user: process.getuid() }),
    });
  });
