import { posix } from "node:path";

/** The pure selection behind related-tests.mjs: which modules import or name each changed path, and the tests that reach a change, nearest first. */

const codePattern = /\.(?:[cm]?[jt]sx?)$/u;
const testPattern = /\.test\.(?:[cm]?[jt]sx?)$/u;
const builtOutputPattern = /["'`](?:\.\.\/)+dist\//u;
const importPattern =
  /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'](\.{1,2}\/[^"'\n]+)["']/gu;
const literalPattern =
  /["'`]((?:\.{1,2}\/)*\.?[\w@-][\w@.*{},-]*(?:\/[\w@.*{},-]*)*)["'`]/gu;
const globCharacter = /[*{]/u;

/**
 * `builtCode`: an integration test or a test that references an ancestor
 * directory's `dist` output directly or through an imported module.
 * @typedef {Readonly<{ builtCode: boolean; distance: number; path: string }>} RelatedTest
 */
/** @typedef {Map<string, Set<string>>} Edges a path and the modules that import or name it */
/** @typedef {Readonly<{ path: string; spreads: boolean }>} Reached */
/** @typedef {Readonly<{ built: Array<string>; importers: Edges; readers: Edges }>} Graph */
/**
 * Exact changed paths and their directory prefixes of two segments or more,
 * indexed once so each string literal does at most three lookups.
 * @typedef {ReadonlyMap<string, Readonly<{ exact: boolean; under: ReadonlyArray<string> }>>} ChangedIndex
 */

const emptyPaths = /** @type {ReadonlyArray<string>} */ ([]);

/** A module's own imports, as tracked paths. @param {string} from @param {string} specifier @param {ReadonlySet<string>} tracked */
const resolveImport = (from, specifier, tracked) => {
  const path = posix.join(posix.dirname(from), specifier);
  const typed = path.replace(/\.([cm]?)js(x?)$/u, ".$1ts$2");
  return [
    path,
    typed,
    typed.replace(/\.ts$/u, ".tsx"),
    `${path}.ts`,
    `${path}.tsx`,
    `${path}/index.ts`,
    `${path}/index.tsx`,
  ].find((candidate) => tracked.has(candidate));
};

/**
 * Every directory prefix of `path` with two segments or more.
 * @param {string} path @returns {ReadonlyArray<string>}
 */
const directoryPrefixes = (path) => {
  const segments = path.split("/");
  return segments.length < 3
    ? emptyPaths
    : segments
        .slice(2)
        .map((_, index) => segments.slice(0, index + 2).join("/"));
};

/** @param {ReadonlyArray<string>} changed @returns {ChangedIndex} */
const indexChangedPaths = (changed) => {
  /** @type {Map<string, { exact: boolean; under: Array<string> }>} */
  const index = new Map();
  /** @param {string} key */
  const entry = (key) => {
    const existing = index.get(key) ?? { exact: false, under: [] };
    index.set(key, existing);
    return existing;
  };
  changed.forEach((path) => {
    entry(path).exact = true;
    directoryPrefixes(path).forEach((prefix) => {
      entry(prefix).under.push(path);
    });
  });
  return index;
};

/**
 * The changed paths a string literal of a module names: the path from the
 * repository root, the module's folder or its package's folder, or every
 * changed path below a named folder of two segments or more (a glob names
 * the folder before its first wildcard). Folders count in a module, not in
 * a test: a test names folders to build its fixtures.
 * @param {Readonly<{ folder: string; folders: boolean; packageRoot: string }>} source
 * @param {string} literal
 * @param {ChangedIndex} changedIndex
 */
const namedPaths = (
  { folder, folders, packageRoot },
  literal,
  changedIndex,
) => {
  const glob = literal.search(globCharacter);
  const text =
    glob === -1 ? literal : literal.slice(0, literal.lastIndexOf("/", glob));
  const candidates = /^\.{1,2}\//u.test(literal)
    ? [posix.join(folder, text)]
    : [text, posix.join(packageRoot, text), posix.join(folder, text)];
  return candidates.flatMap((candidate) => {
    const hit = changedIndex.get(candidate);
    if (hit === undefined) return emptyPaths;
    return [
      ...(hit.exact ? [candidate] : emptyPaths),
      ...(folders ? hit.under : emptyPaths),
    ];
  });
};

/** The nearest folder of `path` with a package.json. @param {string} path @param {ReadonlySet<string>} tracked @returns {string} */
const packageRootOf = (path, tracked) => {
  const folder = posix.dirname(path);
  if (folder === ".") return "";
  return tracked.has(`${folder}/package.json`)
    ? folder
    : packageRootOf(folder, tracked);
};

/** @param {Edges} edges @param {string} target @param {string} module */
const link = (edges, target, module) => {
  edges.set(target, (edges.get(target) ?? new Set()).add(module));
};

/** @param {string} module @param {ReadonlySet<string>} tracked */
const moduleSource = (module, tracked) => ({
  folder: posix.dirname(module),
  folders: !testPattern.test(module),
  packageRoot: packageRootOf(module, tracked),
});

/**
 * Who imports each module, and which modules name each changed path.
 * @param {Readonly<{ changed: ReadonlyArray<string>; read: (path: string) => string; trackedPaths: ReadonlyArray<string> }>} input
 * @returns {Graph}
 */
const dependencyGraph = ({ changed, read, trackedPaths }) => {
  const tracked = new Set(trackedPaths);
  const changedIndex = indexChangedPaths(changed);
  /** @type {Graph} */
  const graph = { built: [], importers: new Map(), readers: new Map() };
  trackedPaths
    .filter((path) => codePattern.test(path))
    .forEach((module) => {
      const text = read(module);
      if (builtOutputPattern.test(text)) graph.built.push(module);
      [...text.matchAll(importPattern)].forEach(([, specifier = ""]) => {
        const target = resolveImport(module, specifier, tracked);
        if (target !== undefined && target !== module)
          link(graph.importers, target, module);
      });
      if (changedIndex.size === 0) return;
      const source = moduleSource(module, tracked);
      [...text.matchAll(literalPattern)]
        .map(([, literal = ""]) => literal)
        .filter((literal) => literal.includes("/") || /\.\w+$/u.test(literal))
        .flatMap((literal) => namedPaths(source, literal, changedIndex))
        .filter((path) => path !== module)
        .forEach((path) => {
          link(graph.readers, path, module);
        });
    });
  return graph;
};

/**
 * Walks out from the changed paths one step at a time and records each
 * path's first distance. A changed module, and whatever imports it, reaches
 * every importer. A module that names a changed file reaches the tests that
 * import it and stops there: its importers use its code, which did not change.
 * @param {ReadonlyArray<Reached>} frontier @param {number} steps
 * @param {Readonly<{ distance: Map<string, number>; graph: Graph; seen: Set<string> }>} state
 * @returns {Map<string, number>}
 */
const walk = (frontier, steps, state) => {
  const { distance, graph, seen } = state;
  const fresh = frontier.filter(
    ({ path, spreads }) =>
      !seen.has(`true:${path}`) && !seen.has(`${String(spreads)}:${path}`),
  );
  if (fresh.length === 0) return distance;
  fresh.forEach(({ path, spreads }) => {
    seen.add(`${String(spreads)}:${path}`);
    if (!distance.has(path)) distance.set(path, steps);
  });
  const next = fresh.flatMap(({ path, spreads }) => [
    ...[...(graph.importers.get(path) ?? [])]
      .filter((module) => spreads || testPattern.test(module))
      .map((module) => ({ path: module, spreads: true })),
    ...[...(graph.readers.get(path) ?? [])].map((module) => ({
      path: module,
      spreads: false,
    })),
  ]);
  return walk(next, steps + 1, state);
};

/**
 * Every test related to the changed paths, nearest first: distance 0 is a
 * changed test, 1 a test that imports or names a changed file, and so on.
 * @param {Readonly<{ changedPaths: ReadonlyArray<string>; read: (path: string) => string; trackedPaths: ReadonlyArray<string> }>} input
 * @returns {ReadonlyArray<RelatedTest>}
 */
export const relatedTests = ({ changedPaths, read, trackedPaths }) => {
  const paths = [...new Set([...trackedPaths, ...changedPaths])];
  const changed = [...new Set(changedPaths)];
  const graph = dependencyGraph({ changed, read, trackedPaths: paths });
  const distance = walk(
    changed.map((path) => ({ path, spreads: true })),
    0,
    { distance: new Map(), graph, seen: new Set() },
  );
  const builtUsers = walk(
    graph.built.map((path) => ({ path, spreads: true })),
    0,
    {
      distance: new Map(),
      graph: { ...graph, readers: new Map() },
      seen: new Set(),
    },
  );
  return [...distance]
    .filter(([path]) => testPattern.test(path))
    .map(([path, steps]) => ({
      builtCode: builtUsers.has(path) || path.includes(".integration.test."),
      distance: steps,
      path,
    }))
    .toSorted(
      (left, right) =>
        left.distance - right.distance || left.path.localeCompare(right.path),
    );
};
