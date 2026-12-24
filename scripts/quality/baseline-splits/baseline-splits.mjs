import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { runGit } from "../change-scope.mjs";

/**
 * What a change did to its files, as the baseline check reads a split.
 * A split moves a baseline entry from an original file to a new one, so
 * the entry may change path when all three hold: the original is
 * `released` (smaller in the same change, in place or renamed; smaller means
 * fewer net lines), the new path is `added` (a file the base lacks) in the
 * same package, and the total of its rule in that package does not grow.
 * Both are regular files: a symlink or a submodule is neither.
 * `packageOf` reads a renamed file's package at the base alone, where it
 * came from; any other path takes the nearest package of the base or the
 * tree. A package never merges with another in the same change.
 * @typedef {Readonly<{ added: ReadonlySet<string>; packageOf: (path: string) => string; released: ReadonlySet<string> }>} Splits
 */

/**
 * A git call, as `runGit` makes it: the folder, the arguments, and what the
 * call returns.
 * @typedef {(root: string, arguments_: ReadonlyArray<string>) => Readonly<{ signal: string | null; status: number; stderr: string; stdout: string }>} Git
 */

/** @param {string} word */
const bare = (word) => (word.endsWith(":") ? word.slice(0, -1) : word);

/**
 * The entry with its path from `paths` cut out, and that path; none when
 * the entry names no path of `paths`, or names two or more. A path counts
 * as a whole word of a part, as in a rename: `a.ts`, `static a.ts` or
 * `a.ts: a message`.
 * @param {string} entry @param {ReadonlySet<string>} paths
 * @returns {Readonly<{ cut: string; path: string }> | undefined}
 */
const slotOf = (entry, paths) => {
  const parts = entry.split(" › ").map((part) => part.split(" "));
  const named = parts
    .flat()
    .map(bare)
    .filter((word) => paths.has(word));
  const [path] = named;
  /** @param {string} word */
  const cutAt = (word) =>
    bare(word) === path ? word.replace(bare(word), "*") : word;
  return named.length === 1 && path !== undefined
    ? {
        cut: parts.map((words) => words.map(cutAt).join(" ")).join(" › "),
        path,
      }
    : undefined;
};

/**
 * The base's entries and what its split files hand on: an entry at a new
 * file counts up to what the released files of its package freed for the
 * same rule, taken in entry order. Entries that name no new file, or two
 * or more, keep their count, and so do entries past the freed total; they
 * fail as growth.
 * @param {ReadonlyMap<string, number>} before the base's entries
 * @param {ReadonlyMap<string, number>} after the tree's entries
 * @param {Splits} splits
 * @returns {ReadonlyMap<string, number>}
 */
export const carriedAcrossSplits = (before, after, splits) => {
  /** @param {string} entry @param {ReadonlySet<string>} paths */
  const groupOf = (entry, paths) => {
    const slot = slotOf(entry, paths);
    return slot === undefined
      ? undefined
      : `${splits.packageOf(slot.path)}\0${slot.cut}`;
  };
  // What each released file's entries shrank by, per rule and package.
  const freed = [...before].reduce((total, [entry, count]) => {
    const group = groupOf(entry, splits.released);
    const left = count - (after.get(entry) ?? 0);
    return group === undefined || left <= 0
      ? total
      : total.set(group, (total.get(group) ?? 0) + left);
  }, /** @type {Map<string, number>} */ (new Map()));
  return [...after]
    .toSorted(([one], [other]) => (one < other ? -1 : Number(one > other)))
    .reduce((carried, [entry, count]) => {
      const group = groupOf(entry, splits.added);
      const known = carried.get(entry) ?? 0;
      const room =
        group === undefined
          ? 0
          : Math.min(count - known, freed.get(group) ?? 0);
      if (group === undefined || room <= 0) return carried;
      freed.set(group, (freed.get(group) ?? 0) - room);
      return carried.set(entry, known + room);
    }, new Map(before));
};

/**
 * One record of `git diff --numstat -z`: the lines gained and lost, then a
 * path, or for a rename an empty path, the old path and the new one.
 * Its groups are the lines gained, the lines lost, the old path of a rename
 * and the path.
 */
const NUMSTAT = /(\d+|-)\t(\d+|-)\t(?:\0([^\0]+)\0)?([^\0]+)\0/gu;

/**
 * Each path a diff lists as smaller, with its path at the base: the same
 * path, or the old one of a rename.
 * @param {string} numstat `git diff --numstat -z`
 * @returns {ReadonlyMap<string, string>}
 */
const shrunkFrom = (numstat) =>
  new Map(
    [...numstat.matchAll(NUMSTAT)]
      .filter(([, gained, lost]) => Number(gained) < Number(lost))
      .map(
        ({ 3: from, 4: path = "" }) =>
          /** @type {const} */ ([path, from ?? path]),
      ),
  );

/**
 * The package of a path: its nearest folder that `holds` a `package.json`,
 * or `.` for none.
 * @param {(folder: string) => boolean} holds
 * @returns {(path: string) => string}
 */
const nearestPackage = (holds) => {
  /** @param {string} folder @returns {string} */
  const nearest = (folder) =>
    folder === "." || holds(folder) ? folder : nearest(dirname(folder));
  return (path) => nearest(dirname(path));
};

/**
 * The package of a path, as a split reads it. A renamed file's is the one it
 * had at the base, from the base's files alone: a `package.json` the change
 * adds never moves it. Any other path takes the nearest package of the base
 * or of the working tree at `root`, so removing a `package.json` never
 * joins two packages.
 * @param {string} root @param {string} listing the base's file paths, NUL-separated
 * @param {ReadonlyMap<string, string>} origins each smaller path and its path at the base
 * @returns {(path: string) => string}
 */
const packageReader = (root, listing, origins) => {
  const folders = new Set(
    listing
      .split("\0")
      .filter((path) => basename(path) === "package.json")
      .map((path) => dirname(path)),
  );
  const atBase = nearestPackage((folder) => folders.has(folder));
  const inTree = nearestPackage(
    (folder) =>
      folders.has(folder) || existsSync(join(root, folder, "package.json")),
  );
  return (path) => {
    const from = origins.get(path);
    return from === undefined || from === path ? inTree(path) : atBase(from);
  };
};

/**
 * One record of `git diff --raw -z`: the old and the new mode, the hashes, a
 * status, then a path, or for a rename the old path and the new one. Its
 * groups are the new mode and the path.
 */
const RAW = /:\d+ (\d+) \w+ \w+ (?:[CR]\d*\0[^\0]+|[A-Z]\d*)\0([^\0]+)\0/gu;

/** The modes of a regular file, plain or executable. */
const REGULAR = new Set(["100644", "100755"]);

/**
 * The paths a diff lists that are no regular file: a symlink or a submodule.
 * A file that changes kind is a typechange, which the diff filter leaves out.
 * @param {string} raw `git diff --raw -z`
 * @returns {ReadonlySet<string>}
 */
const irregularIn = (raw) =>
  new Set(
    [...raw.matchAll(RAW)]
      .filter(({ 1: mode = "" }) => !REGULAR.has(mode))
      .map(({ 2: path = "" }) => path),
  );

/**
 * The output of a `git diff --find-renames` between `since` (the last of
 * `flags`) and the working tree, with the search for renames lifted of its
 * limit; none when git fails or warns. Git warns when it skips the search,
 * and then lists a renamed file as deleted and added.
 * @param {Git} git @param {string} root
 * @param {ReadonlyArray<string>} flags
 * @returns {string | undefined}
 */
export const renameDiff = (git, root, flags) => {
  const run = git(root, ["diff", "--find-renames", "-l0", ...flags]);
  return run.signal === null && run.status === 0 && run.stderr === ""
    ? run.stdout
    : undefined;
};

/**
 * The files the working tree added since the commit `since`, those it
 * released, and the package of a path. A file that shrinks in the same
 * change, in place or renamed, releases its entries: they sit at its new
 * path, and a renamed one's package is the one it had at the base, where a
 * package.json the change adds does not count. A renamed file that does not
 * shrink and a deleted file release nothing, and a rename's destination is
 * no new file. A symlink or a submodule is neither added nor released. A
 * failed or warned git call finds no file, so no split carries and the
 * check fails closed.
 * @param {string} root @param {string} since
 * @param {Git} [git]
 * @returns {Splits}
 */
export const splitsSince = (root, since, git = runGit) => {
  /** @param {...string} flags */
  const diff = (...flags) => renameDiff(git, root, [...flags, "-z", since]);
  const names = diff("--name-only", "--diff-filter=A");
  const sizes = diff("--numstat", "--diff-filter=MR");
  const modes = diff("--raw", "--diff-filter=AMR");
  const listed = git(root, ["ls-tree", "-r", "--name-only", "-z", since]);
  if (
    names === undefined ||
    sizes === undefined ||
    modes === undefined ||
    listed.signal !== null ||
    listed.status !== 0
  )
    return { added: new Set(), packageOf: () => ".", released: new Set() };
  const irregular = irregularIn(modes);
  const regular = (/** @type {string} */ path) =>
    path !== "" && !irregular.has(path);
  const origins = shrunkFrom(sizes);
  return {
    added: new Set(names.split("\0").filter(regular)),
    packageOf: packageReader(root, listed.stdout, origins),
    released: new Set([...origins.keys()].filter(regular)),
  };
};
