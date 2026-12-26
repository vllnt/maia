import console from "node:console";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { runRepositoryGit } from "../../lib/process.mjs";
import { foldersOf } from "../../quality/gate-checks/path-references.mjs";
import { isDirectRun, repositoryRoot } from "../environment.mjs";

import { parsePlan, planMoves } from "./plan.mjs";
import { rewriteImports } from "./rewrite/imports.mjs";
import { extendAllowList, pathRewriter } from "./rewrite/paths.mjs";

/**
 * The restructure codemod. It reads a move plan, moves every tracked file the
 * plan names, and rewrites what names them: relative imports in sources, and
 * repository and workspace paths in configuration, CI, baselines, scripts and
 * documentation. It writes nothing without `--write`, and refuses to write when
 * the plan conflicts or an import it must rewrite does not resolve.
 *
 *   node scripts/dev/restructure/move.mjs <plan.json> [--write] [--map <file>]
 *
 * `--map` writes every moved file as `[from, to]`, the path map a reviewer
 * reads instead of the diff and the public surface proof reads. A dry run
 * writes it too, when nothing stops the move.
 */

const sourceFile = /\.[cm]?[jt]sx?$/u;
// Release notes and the lockfile record history and resolved packages, not paths.
const keptAsWritten = /(?:^|\/)(?:CHANGELOG\.md|pnpm-lock\.yaml)$/u;
// The secret scan's allow-list gains paths and never loses one: see
// `extendAllowList`.
const allowList = ".gitleaks.toml";
const staging = ".restructure-staging";

/**
 * @typedef {Readonly<{
 *   edits: ReadonlyMap<string, string>;
 *   errors: ReadonlyArray<string>;
 *   map: ReadonlyMap<string, string>;
 *   notices: ReadonlyArray<string>;
 *   unresolved: ReadonlyArray<string>;
 * }>} Restructure
 */

/**
 * A plan's moves over the tracked files, and every reason it cannot run.
 * @param {import("./plan.mjs").Plan} plan @param {ReadonlyArray<string>} files
 * @returns {Readonly<{ errors: ReadonlyArray<string>; move: import("./rewrite/imports.mjs").Move }>}
 */
export const planMove = (plan, files) => {
  const { errors, map } = planMoves(plan, files);
  return {
    errors,
    move: {
      map,
      plan,
      remaining: foldersOf(files.map((file) => map.get(file) ?? file)),
      tree: { files: new Set(files), folders: foldersOf(files) },
    },
  };
};

/**
 * Pure: the new path of every moved file, and the new text of every file
 * whose text changes, keyed by its current path. `notices` lists what a
 * person checks after the move; `errors` and `unresolved` stop it.
 * @param {Readonly<{
 *   files: ReadonlyArray<string>;
 *   plan: import("./plan.mjs").Plan;
 *   read: (file: string) => string | undefined;
 * }>} input `read` returns undefined for a binary file
 * @returns {Restructure}
 */
export const restructure = ({ files, plan, read }) => {
  const { errors, move } = planMove(plan, files);
  const { map } = move;
  if (errors.length > 0)
    return { edits: new Map(), errors, map, notices: [], unresolved: [] };
  const rewritePaths = pathRewriter(move);
  /** @type {Map<string, string>} */
  const edits = new Map();
  /** @type {Array<string>} */
  const unresolved = [];
  /** @type {Array<string>} */
  const notices = [];
  files
    .filter((file) => !keptAsWritten.test(file))
    .forEach((file) => {
      const text = read(file);
      if (text === undefined) return;
      const next = rewriteText(
        { file, move, notices, text, unresolved },
        rewritePaths,
      );
      if (next !== text) edits.set(file, next);
    });
  return { edits, errors, map, notices, unresolved };
};

/**
 * One file's new text, with what it reports added to the lists.
 * @param {Readonly<{ file: string; move: import("./rewrite/imports.mjs").Move; notices: Array<string>; text: string; unresolved: Array<string> }>} input
 * @param {(file: string, text: string) => string} rewritePaths
 */
const rewriteText = (
  { file, move, notices, text, unresolved },
  rewritePaths,
) => {
  if (file === allowList) {
    const extended = extendAllowList(text, move);
    notices.push(...extended.notices);
    return extended.text;
  }
  if (!sourceFile.test(file)) return rewritePaths(file, text);
  const imported = rewriteImports({ file, move, text });
  unresolved.push(...imported.unresolved);
  notices.push(...imported.notices);
  return rewritePaths(file, imported.text);
};

/**
 * Runs Git in `root` and fails on a non-zero exit.
 * @param {string} root @param {ReadonlyArray<string>} arguments_ @param {string} [input]
 */
const git = (root, arguments_, input) => {
  const result = runRepositoryGit({
    arguments: [...arguments_],
    cwd: root,
    input,
  });
  if (result.status !== 0)
    throw new Error(`git ${arguments_.join(" ")}: ${result.stderr}`);
  return result.stdout;
};

/** Every tracked file under `root`. @param {string} root */
export const trackedFiles = (root) =>
  git(root, ["ls-files", "-z"])
    .split("\0")
    .filter((file) => file !== "");

/** A reader for `root`: a file's text, or undefined when it holds a NUL byte. @param {string} root */
export const textReader = (root) => (/** @type {string} */ file) => {
  const text = readFileSync(join(root, file), "utf8");
  return text.includes("\0") ? undefined : text;
};

/**
 * Moves every file to a staging folder, then to its target, so a chain or a
 * swap loses no file, and removes the folders the move left empty.
 * @param {string} root @param {ReadonlyMap<string, string>} map
 */
const moveThroughStaging = (root, map) => {
  const moves = [...map].map(([from, to], index) => ({
    from,
    held: join(staging, String(index)),
    to,
  }));
  mkdirSync(join(root, staging));
  moves.forEach(({ from, held }) => {
    renameSync(join(root, from), join(root, held));
  });
  moves.forEach(({ held, to }) => {
    mkdirSync(dirname(join(root, to)), { recursive: true });
    renameSync(join(root, held), join(root, to));
  });
  rmdirSync(join(root, staging));
  [...foldersOf([...map.keys()])]
    .toSorted((left, right) => right.length - left.length)
    .forEach((folder) => {
      const path = join(root, folder);
      if (existsSync(path) && readdirSync(path).length === 0) rmdirSync(path);
    });
};

/**
 * Applies a restructure in `root`: writes the new texts, moves the files in
 * two steps through a staging folder (so a chain or a swap of moves loses
 * no file), removes the folders they left empty and stages every change, so
 * Git records each move as a rename. It refuses to start when an untracked
 * file sits where a file moves to.
 * @param {string} root @param {Restructure} result
 */
export const applyRestructure = (root, { edits, map }) => {
  const blocked = [
    ...[...map.values()].filter((to) => !map.has(to)),
    staging,
  ].filter((path) => existsSync(join(root, path)));
  if (blocked.length > 0)
    throw new Error(
      `Nothing moved: ${blocked.join(", ")} already exists; move it aside first.`,
    );
  edits.forEach((text, file) => {
    writeFileSync(join(root, file), text);
  });
  moveThroughStaging(root, map);
  const staged = [
    ...new Set([...edits.keys(), ...map.keys(), ...map.values()]),
  ];
  git(
    root,
    ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"],
    `${staged.join("\0")}\0`,
  );
};

/**
 * The command: reads the plan, reports, and with `write` applies it. It
 * writes the path map when nothing stops the move, and never otherwise.
 * @param {Readonly<{ map?: string | undefined; planFile: string; root: string; write?: boolean | undefined }>} options
 * @returns {boolean} whether the move can run
 */
export const runMove = ({ map: mapFile, planFile, root, write }) => {
  const result = restructure({
    files: trackedFiles(root),
    plan: parsePlan(readFileSync(planFile, "utf8")),
    read: textReader(root),
  });
  const problems = [...result.errors, ...result.unresolved];
  result.notices.forEach((notice) => {
    console.warn(notice);
  });
  problems.forEach((problem) => {
    console.error(problem);
  });
  console.info(
    `${String(result.map.size)} files move, ${String(result.edits.size)} files change.`,
  );
  if (problems.length > 0) {
    console.error("Nothing written: fix the plan or the imports above first.");
    return false;
  }
  if (mapFile !== undefined)
    writeFileSync(
      mapFile,
      `${JSON.stringify([...result.map].toSorted(), undefined, 2)}\n`,
    );
  if (write === true) applyRestructure(root, result);
  else console.info("Dry run: pass --write to apply.");
  return true;
};

if (isDirectRun(import.meta.url)) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { map: { type: "string" }, write: { type: "boolean" } },
  });
  const [planFile] = positionals;
  if (planFile === undefined)
    throw new TypeError("Usage: move.mjs <plan.json> [--write] [--map <file>]");
  if (!runMove({ ...values, planFile, root: repositoryRoot }))
    process.exitCode = 1;
}
