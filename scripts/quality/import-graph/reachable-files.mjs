import console from "node:console";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { listSourcePaths } from "../../eslint/source-organization/index.mjs";
import { runChecked } from "../../lib/process.mjs";
import { readSpecifiers } from "../dependency-graph.mjs";

/**
 * Production reachability: every non-test source file of a checked workspace
 * is reachable from an entry point, or sits in a baseline that shrinks with a
 * reason. A file that no entry reaches has no production importer; a type import counts as reaching it.
 *
 * Entry points are the package `bin` and `exports` (read back from `dist/`
 * to `src/`), every `dist/` file a workspace script or a `package.json` script loads, and the files
 * that start by path with no import reaching them, which
 * `pathStartedEntries` names with the reason each one is an entry.
 * @typedef {Readonly<{ directory: string; pathStartedEntries: Readonly<Record<string, string>> }>} Workspace
 * @typedef {Readonly<{ schemaVersion: 1; unreachable: Readonly<Record<string, string>> }>} Baseline
 */

export const baselinePath =
  "scripts/quality/import-graph/reachable-files-baseline.json";

/** Workspaces under the check; name a workspace's entry points before adding it. @type {ReadonlyArray<Workspace>} */
export const workspaces = [
  { directory: "services/node", pathStartedEntries: {} },
];

const testSourcePattern =
  /(?:\.(?:spec|test)\.[cm]?[jt]sx?$|\.d\.ts$|\/testing\/)/u;
const extensionPattern = /\.(?:[cm]?[jt]sx?)$/u;

/** @param {string} path */
const isTestSource = (path) => testSourcePattern.test(path);

/**
 * The source file a built path stands for: `dist/bin/x.mjs` is `src/bin/x.ts`.
 * @param {string} directory @param {string} built @param {ReadonlySet<string>} files
 */
const sourceOfBuilt = (directory, built, files) => {
  const stem = built
    .replace(/^\.\/?/u, "")
    .replace(/^dist\//u, "")
    .replace(/\.(?:[cm]?js|d\.ts)$/u, "");
  return [".ts", ".tsx", "/index.ts"]
    .map((suffix) => `${directory}/src/${stem}${suffix}`)
    .find((path) => files.has(path));
};

/** @param {unknown} value @returns {Array<string>} */
const builtPaths = (value) => {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(builtPaths);
};

/**
 * The source file a relative import loads.
 * @param {string} from @param {string} specifier @param {ReadonlySet<string>} files
 */
const resolveRelative = (from, specifier, files) => {
  if (!specifier.startsWith(".")) return;
  const base = posix
    .join(posix.dirname(from), specifier)
    .replace(/\.(?:[cm]?js)$/u, "");
  return [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ].find((path) => files.has(path) && extensionPattern.test(path));
};

/** The commands of a manifest `scripts` field. @param {unknown} value @returns {Array<string>} */
const builtScripts = (value) =>
  typeof value === "object" && value !== null
    ? Object.values(value).filter((command) => typeof command === "string")
    : [];

/** The `dist/` files a text names. @param {string} text */
const builtPathsIn = (text) =>
  [...text.matchAll(/dist\/([\w./-]+\.(?:[cm]?js))/gu)].map(
    (match) => `dist/${match[1] ?? ""}`,
  );

/**
 * Files an entry loads by name: the `dist/` paths of the scripts and of the
 * package manifest.
 * @param {Workspace} workspace @param {ReadonlyMap<string, string>} texts @param {ReadonlySet<string>} files
 */
export const entriesOf = ({ directory, pathStartedEntries }, texts, files) => {
  /** @type {Readonly<Record<string, unknown>>} */
  const manifest = JSON.parse(texts.get(`${directory}/package.json`) ?? "{}");
  const manifestScripts = builtScripts(manifest.scripts);
  const scriptLoads = [
    ...manifestScripts,
    ...[...texts]
      .filter(([path]) => path.startsWith(`${directory}/scripts/`))
      .map(([, text]) => text),
  ].flatMap(builtPathsIn);
  const loaded = [
    ...[manifest.bin, manifest.main, manifest.exports].flatMap(builtPaths),
    ...scriptLoads,
  ].map((built) => sourceOfBuilt(directory, built, files));
  return [...loaded, ...Object.keys(pathStartedEntries)].filter(
    (path) => path !== undefined,
  );
};

/**
 * The production source files of a workspace that no entry reaches.
 * @param {Workspace} workspace @param {ReadonlyMap<string, string>} texts every repository file by path
 * @returns {ReadonlyArray<string>}
 */
export const unreachableFiles = (workspace, texts) => {
  const files = new Set(texts.keys());
  const production = [...files].filter(
    (path) =>
      path.startsWith(`${workspace.directory}/src/`) &&
      extensionPattern.test(path) &&
      !isTestSource(path),
  );
  /**
   * One round loads every new file of the frontier once; a round that finds
   * nothing new ends the walk. A file joins `seen` once, so the rounds
   * number at most the files, and the work is linear in files and imports.
   * @param {ReadonlySet<string>} seen @param {ReadonlyArray<string>} frontier @param {number} rounds @returns {ReadonlySet<string>}
   */
  const reach = (seen, frontier, rounds) => {
    const fresh = [...new Set(frontier)].filter((path) => !seen.has(path));
    if (fresh.length === 0 || rounds <= 0) return seen;
    const next = fresh.flatMap((path) =>
      readSpecifiers(path, texts.get(path) ?? "").flatMap(
        ({ specifier }) => resolveRelative(path, specifier, files) ?? [],
      ),
    );
    return reach(new Set([...seen, ...fresh]), next, rounds - 1);
  };
  const seen = reach(new Set(), entriesOf(workspace, texts, files), files.size);
  return production.filter((path) => !seen.has(path)).sort();
};

/** @param {string} root @returns {Baseline} */
const readBaseline = (root) => {
  /** @type {Baseline} */
  const baseline = JSON.parse(
    readFileSync(resolve(root, baselinePath), "utf8"),
  );
  return baseline;
};

/** Every file the check reads, by repository path. @param {string} root */
export const readTexts = (root) => {
  const manifests = workspaces.map(
    ({ directory }) => `${directory}/package.json`,
  );
  const scripts = workspaces.flatMap(({ directory }) =>
    listScripts(root, directory),
  );
  return new Map(
    [...listSourcePaths(root), ...manifests, ...scripts]
      .filter((path) => existsSync(resolve(root, path)))
      .map((path) => [path, readFileSync(resolve(root, path), "utf8")]),
  );
};

/** The script files of a workspace; `listSourcePaths` leaves them out. @param {string} root @param {string} directory */
const listScripts = (root, directory) =>
  runChecked({
    arguments: [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      `${directory}/scripts`,
    ],
    command: "git",
    cwd: root,
  })
    .split("\0")
    .filter((path) => extensionPattern.test(path));

/**
 * Unreachable files across the checked workspaces.
 * @param {ReadonlyMap<string, string>} texts @param {ReadonlyArray<Workspace>} checked
 */
const deadFiles = (texts, checked) =>
  new Set(checked.flatMap((workspace) => unreachableFiles(workspace, texts)));

/**
 * The ledger findings: a new unreachable file, or a baseline entry that is
 * reachable or gone.
 * @param {Baseline} baseline @param {ReadonlyMap<string, string>} texts @param {ReadonlyArray<Workspace>} [checked]
 */
export const reachableFindings = (baseline, texts, checked = workspaces) => {
  const dead = deadFiles(texts, checked);
  const added = [...dead]
    .filter((path) => !Object.hasOwn(baseline.unreachable, path))
    .map(
      (path) =>
        `${path}: no entry point reaches this file. Delete it, import it from production code, or list the entry in scripts/quality/import-graph/reachable-files.mjs.`,
    );
  const resolved = Object.keys(baseline.unreachable)
    .filter((path) => !dead.has(path))
    .map(
      (path) =>
        `${baselinePath}: ${path} is reachable or gone; run "node scripts/quality/import-graph/reachable-files.mjs --prune".`,
    );
  return {
    dead,
    findings: [...added, ...resolved],
  };
};

/**
 * The baseline without its resolved entries. A new unreachable file throws:
 * pruning never adds debt.
 * @param {Baseline} baseline @param {ReadonlyMap<string, string>} texts @param {ReadonlyArray<Workspace>} [checked]
 * @returns {Baseline}
 */
export const prunedBaseline = (baseline, texts, checked = workspaces) => {
  const dead = deadFiles(texts, checked);
  const added = [...dead].filter(
    (path) => !Object.hasOwn(baseline.unreachable, path),
  );
  if (added.length > 0)
    throw new Error(
      `Refusing to prune; new unreachable files:\n${added.join("\n")}`,
    );
  return {
    ...baseline,
    unreachable: Object.fromEntries(
      Object.entries(baseline.unreachable).filter(([path]) => dead.has(path)),
    ),
  };
};

/**
 * The ledger, in the shape the other ledgers report.
 * @param {Readonly<{ root: string }>} options
 */
export const checkReachableFiles = ({ root }) => {
  const { dead, findings } = reachableFindings(
    readBaseline(root),
    readTexts(root),
  );
  return {
    findings,
    summary: [
      `Reachable files: ${String(dead.size)} baselined unreachable file(s) in ${workspaces.map(({ directory }) => directory).join(", ")}.`,
    ],
  };
};

/** Drops baseline entries that resolved; never adds one. @param {string} root */
export const pruneReachableFiles = (root) => {
  writeFileSync(
    resolve(root, baselinePath),
    `${JSON.stringify(prunedBaseline(readBaseline(root), readTexts(root)), undefined, 2)}\n`,
  );
};

const run = () => {
  const [flag, ...rest] = process.argv.slice(2);
  if (rest.length > 0 || (flag !== undefined && flag !== "--prune"))
    throw new Error("Usage: reachable-files.mjs [--prune]");
  if (flag === "--prune") {
    pruneReachableFiles(repositoryRoot);
    return;
  }
  const { findings, summary } = checkReachableFiles({ root: repositoryRoot });
  summary.forEach((line) => {
    console.info(line);
  });
  findings.forEach((line) => {
    console.error(line);
  });
  if (findings.length > 0) process.exitCode = 1;
};

if (isDirectRun(import.meta.url)) {
  try {
    run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
