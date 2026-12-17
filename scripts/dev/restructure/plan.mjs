/**
 * A move plan, as the restructure codemod reads it: a list of `{ from, to }`
 * repository paths. An entry moves one tracked file, or a folder with every
 * tracked file under it. A file entry inside a moved folder renames that one
 * file (the no-stutter and role-name renames): the longest matching `from`
 * decides each file's new path.
 */

/** @typedef {Readonly<{ from: string; to: string }>} MoveEntry */
/** @typedef {Readonly<{ errors: ReadonlyArray<string>; map: ReadonlyMap<string, string> }>} MovePlan */

/** @param {string} path */
const clean = (path) => path.replace(/\/+$/u, "");

/** @param {string} file @param {string} from */
const isUnder = (file, from) => file === from || file.startsWith(`${from}/`);

/**
 * Reads a plan file's JSON.
 * @param {string} text @returns {ReadonlyArray<MoveEntry>}
 */
export const parsePlan = (text) => {
  const { moves } = /** @type {{ moves?: unknown }} */ (JSON.parse(text));
  if (!Array.isArray(moves))
    throw new TypeError(
      'A move plan is { "moves": [{ "from": "<path>", "to": "<path>" }] }',
    );
  return moves.map((entry, index) => {
    const { from, to } = /** @type {{ from?: unknown; to?: unknown }} */ (
      entry
    );
    if (
      typeof from !== "string" ||
      typeof to !== "string" ||
      from === "" ||
      to === ""
    )
      throw new TypeError(
        `Move ${String(index + 1)} needs a "from" and a "to" path`,
      );
    return { from: clean(from), to: clean(to) };
  });
};

/**
 * Every tracked file's new path, and every reason the plan cannot run.
 * @param {ReadonlyArray<MoveEntry>} entries
 * @param {ReadonlyArray<string>} files tracked files, repository-relative
 * @returns {MovePlan}
 */
export const planMoves = (entries, files) => {
  const ordered = entries.toSorted(
    (left, right) => right.from.length - left.from.length,
  );
  const map = new Map(
    files.flatMap((file) => {
      const entry = ordered.find(({ from }) => isUnder(file, from));
      if (entry === undefined) return [];
      const target = entry.to + file.slice(entry.from.length);
      return target === file ? [] : [/** @type {const} */ ([file, target])];
    }),
  );
  return { errors: planErrors(entries, files, map), map };
};

/**
 * @param {ReadonlyArray<MoveEntry>} entries
 * @param {ReadonlyArray<string>} files
 * @param {ReadonlyMap<string, string>} map
 */
const planErrors = (entries, files, map) => {
  const staying = new Set(files.filter((file) => !map.has(file)));
  /** @type {Map<string, string>} */
  const seen = new Map();
  const duplicates = [...map].flatMap(([file, target]) => {
    const other = seen.get(target);
    seen.set(target, file);
    return other === undefined
      ? []
      : [`${other} and ${file} would both move to ${target}`];
  });
  return [
    ...entries
      .filter(({ from }) => !files.some((file) => isUnder(file, from)))
      .map(({ from }) => `"${from}" names no tracked file or folder`),
    ...[...map]
      .filter(([, target]) => staying.has(target))
      .map(
        ([file, target]) => `${file} would overwrite ${target}, which stays`,
      ),
    ...duplicates,
  ];
};
