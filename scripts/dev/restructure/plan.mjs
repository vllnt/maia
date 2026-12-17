import { posix } from "node:path";

/**
 * A move plan, as the restructure codemod reads it: a list of `{ from, to }`
 * repository paths. An entry moves one tracked file, or a folder with every
 * tracked file under it. A file entry inside a moved folder renames that one
 * file (the no-stutter and role-name renames): the longest matching `from`
 * decides each file's new path. An entry whose `to` equals its `from` moves
 * nothing by itself; with `testSubfolder` it moves that scope's tests.
 *
 * `testSubfolder` (for example `"test"`) moves every test file
 * (`*.test.*`, `*.spec.*`) an entry covers into that subfolder of the folder it lands in:
 * `src/session/create.test.ts` to `src/work/session/test/create.test.ts`. A
 * test already inside such a subfolder keeps its place.
 */

/** @typedef {Readonly<{ from: string; to: string }>} MoveEntry */
/** @typedef {Readonly<{ moves: ReadonlyArray<MoveEntry>; testSubfolder?: string }>} Plan */
/** @typedef {Readonly<{ errors: ReadonlyArray<string>; map: ReadonlyMap<string, string> }>} MovePlan */

/** @param {string} path */
const clean = (path) => path.replace(/\/+$/u, "");

/** @param {string} file @param {string} from */
export const isUnder = (file, from) =>
  file === from || file.startsWith(`${from}/`);

const testFile = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;

/** @param {unknown} entry @param {number} index @returns {MoveEntry} */
const parseEntry = (entry, index) => {
  const { from, to } = /** @type {{ from?: unknown; to?: unknown }} */ (entry);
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
};

/**
 * Reads a plan file's JSON.
 * @param {string} text @returns {Plan}
 */
export const parsePlan = (text) => {
  const { moves, testSubfolder } =
    /** @type {{ moves?: unknown; testSubfolder?: unknown }} */ (
      JSON.parse(text)
    );
  if (!Array.isArray(moves))
    throw new TypeError(
      'A move plan is { "moves": [{ "from": "<path>", "to": "<path>" }], "testSubfolder"?: "<name>" }',
    );
  if (
    testSubfolder !== undefined &&
    (typeof testSubfolder !== "string" || !/^[\w.-]+$/u.test(testSubfolder))
  )
    throw new TypeError('"testSubfolder" is one folder name, such as "test"');
  return {
    moves: moves.map(parseEntry),
    ...(testSubfolder === undefined ? {} : { testSubfolder }),
  };
};

/**
 * A path's place inside the test subfolder of its folder, when it names a
 * test file (or a glob of them) that is not there yet.
 * @param {string} path @param {string | undefined} subfolder
 */
export const intoTestSubfolder = (path, subfolder) => {
  if (subfolder === undefined || !testFile.test(path)) return path;
  const folder = posix.dirname(path);
  const parent = posix.basename(folder);
  return parent === subfolder || parent === "**"
    ? path
    : `${folder}/${subfolder}/${posix.basename(path)}`;
};

/**
 * The entry that decides a path's new place: the longest `from` above it.
 * @param {ReadonlyArray<MoveEntry>} moves @param {string} path
 */
export const entryFor = (moves, path) =>
  moves
    .filter(({ from }) => isUnder(path, from))
    .toSorted((left, right) => right.from.length - left.from.length)
    .at(0);

/**
 * Every tracked file's new path, and every reason the plan cannot run.
 * @param {Plan} plan
 * @param {ReadonlyArray<string>} files tracked files, repository-relative
 * @returns {MovePlan}
 */
export const planMoves = (plan, files) => {
  const map = new Map(
    files.flatMap((file) => {
      const entry = entryFor(plan.moves, file);
      if (entry === undefined) return [];
      const target = intoTestSubfolder(
        entry.to + file.slice(entry.from.length),
        plan.testSubfolder,
      );
      return target === file ? [] : [/** @type {const} */ ([file, target])];
    }),
  );
  return { errors: planErrors(plan.moves, files, map), map };
};

/** Every folder above a path. @param {string} path */
const ancestorsOf = (path) =>
  path
    .split("/")
    .slice(0, -1)
    .map((_, index, parts) => parts.slice(0, index + 1).join("/"));

/**
 * @param {ReadonlyArray<MoveEntry>} moves
 * @param {ReadonlyArray<string>} files
 * @param {ReadonlyMap<string, string>} map
 */
const planErrors = (moves, files, map) => [
  ...moves
    .filter(({ from }, index) =>
      moves.slice(0, index).some((earlier) => earlier.from === from),
    )
    .map(({ from }) => `"${from}" is moved by more than one entry`),
  ...moves
    .filter(({ from }) => !files.some((file) => isUnder(file, from)))
    .map(({ from }) => `"${from}" names no tracked file or folder`),
  ...targetErrors(files, map),
];

/**
 * Where targets clash: with a staying file, with each other, or as a file
 * and a folder of the same path.
 * @param {ReadonlyArray<string>} files @param {ReadonlyMap<string, string>} map
 */
const targetErrors = (files, map) => {
  const staying = files.filter((file) => !map.has(file));
  const stayingSet = new Set(staying);
  const targets = new Set(map.values());
  const final = new Set([...staying, ...targets]);
  return [
    ...[...map]
      .filter(([, target]) => stayingSet.has(target))
      .map(
        ([file, target]) => `${file} would overwrite ${target}, which stays`,
      ),
    ...duplicateTargets(map),
    ...[...targets].flatMap((target) =>
      ancestorsOf(target)
        .filter((folder) => final.has(folder))
        .map((folder) => `${target} would need ${folder}, a file, as a folder`),
    ),
    ...staying.flatMap((file) =>
      ancestorsOf(file)
        .filter((folder) => targets.has(folder))
        .map((folder) => `${folder} would land on the folder of ${file}`),
    ),
  ];
};

/** Two files that move to one path. @param {ReadonlyMap<string, string>} map */
const duplicateTargets = (map) => {
  /** @type {Map<string, string>} */
  const seen = new Map();
  return [...map].flatMap(([file, target]) => {
    const other = seen.get(target);
    seen.set(target, file);
    return other === undefined
      ? []
      : [`${other} and ${file} would both move to ${target}`];
  });
};
