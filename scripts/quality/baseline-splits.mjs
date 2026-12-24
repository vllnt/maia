import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { runGit } from "./change-scope.mjs";

/**
 * What a change did to its files, as the baseline check reads a split.
 * A split moves a baseline entry from an original file to a new one, so
 * the entry may change path when all three hold: the original is
 * `released` (deleted, renamed away or smaller in the same change), the
 * new path is `added` (a file the base lacks) in the same package, and the
 * total of its rule in that package does not grow.
 * @typedef {Readonly<{ added: ReadonlySet<string>; packageOf: (path: string) => string; released: ReadonlySet<string> }>} Splits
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
 * The files the working tree added since the commit `since`, and those it
 * released: deleted, made smaller, or renamed to (`renames`' new paths,
 * where an original's entries now sit). A failed diff finds none, so no
 * split carries and the check fails closed.
 * @param {string} root @param {string} since
 * @param {ReadonlyMap<string, string>} [renames] each old path to its new one
 * @returns {Pick<Splits, "added" | "released">}
 */
export const splitsSince = (root, since, renames = new Map()) => {
  /** @param {...string} flags */
  const diff = (...flags) =>
    runGit(root, ["diff", "--no-renames", ...flags, "-z", since]);
  const names = diff("--name-status", "--diff-filter=AD");
  const sizes = diff("--numstat", "--diff-filter=M");
  if ([names, sizes].some((run) => run.signal !== null || run.status !== 0))
    return { added: new Set(), released: new Set() };
  // Each change is two fields: its status and its path.
  const fields = names.stdout.split("\0");
  const changes = Array.from(
    { length: Math.floor(fields.length / 2) },
    (_, index) => [fields[index * 2], fields[index * 2 + 1] ?? ""],
  );
  /** @param {string} status */
  const pathsOf = (status) =>
    changes.filter(([found]) => found === status).map(([, path]) => path ?? "");
  // A modified file is smaller when it lost more lines than it gained.
  const smaller = sizes.stdout.split("\0").flatMap((record) => {
    const [gained, lost, ...path] = record.split("\t");
    return Number(lost) > Number(gained) ? [path.join("\t")] : [];
  });
  return {
    added: new Set(pathsOf("A")),
    released: new Set([...pathsOf("D"), ...smaller, ...renames.values()]),
  };
};

/**
 * The package of a path: its nearest folder with a `package.json` in the
 * working tree at `root`, or `.` for none.
 * @param {string} root
 * @returns {(path: string) => string}
 */
export const packageIn = (root) => {
  /** @param {string} folder @returns {string} */
  const nearest = (folder) =>
    folder === "." || existsSync(join(root, folder, "package.json"))
      ? folder
      : nearest(dirname(folder));
  return (path) => nearest(dirname(path));
};
