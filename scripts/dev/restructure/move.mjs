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
import { foldersOf } from "../../quality/path-references.mjs";
import { isDirectRun, repositoryRoot } from "../environment.mjs";

import { rewriteImports } from "./imports.mjs";
import { pathRewriter } from "./paths.mjs";
import { parsePlan, planMoves } from "./plan.mjs";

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
 * reads instead of the diff.
 */

const sourceFile = /\.[cm]?[jt]sx?$/u;
// Release notes and the lockfile record history and resolved packages, not paths.
const keptAsWritten = /(?:^|\/)(?:CHANGELOG\.md|pnpm-lock\.yaml)$/u;

/**
 * @typedef {Readonly<{
 *   edits: ReadonlyMap<string, string>;
 *   errors: ReadonlyArray<string>;
 *   map: ReadonlyMap<string, string>;
 *   unresolved: ReadonlyArray<string>;
 * }>} Restructure
 */

/**
 * Pure: the new path of every moved file, and the new text of every file
 * whose text changes, keyed by its current path.
 * @param {Readonly<{
 *   entries: ReadonlyArray<import("./plan.mjs").MoveEntry>;
 *   files: ReadonlyArray<string>;
 *   read: (file: string) => string | undefined;
 * }>} input `read` returns undefined for a binary file
 * @returns {Restructure}
 */
export const restructure = ({ entries, files, read }) => {
  const { errors, map } = planMoves(entries, files);
  if (errors.length > 0)
    return { edits: new Map(), errors, map, unresolved: [] };
  const tree = { files: new Set(files), folders: foldersOf(files) };
  const rewritePaths = pathRewriter(entries);
  /** @type {Map<string, string>} */
  const edits = new Map();
  /** @type {Array<string>} */
  const unresolved = [];
  files
    .filter((file) => !keptAsWritten.test(file))
    .forEach((file) => {
      const text = read(file);
      if (text === undefined) return;
      const imported = sourceFile.test(file)
        ? rewriteImports({ file, map, text, tree })
        : undefined;
      unresolved.push(...(imported?.unresolved ?? []));
      const next = rewritePaths(file, imported?.text ?? text);
      if (next !== text) edits.set(file, next);
    });
  return { edits, errors, map, unresolved };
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
 * Applies a restructure in `root`: writes the new texts, moves the files,
 * removes the folders they left empty and stages every change, so Git
 * records each move as a rename.
 * @param {string} root @param {Restructure} result
 */
export const applyRestructure = (root, { edits, map }) => {
  edits.forEach((text, file) => {
    writeFileSync(join(root, file), text);
  });
  map.forEach((to, from) => {
    mkdirSync(dirname(join(root, to)), { recursive: true });
    renameSync(join(root, from), join(root, to));
  });
  [...foldersOf([...map.keys()])]
    .toSorted((left, right) => right.length - left.length)
    .forEach((folder) => {
      const path = join(root, folder);
      if (existsSync(path) && readdirSync(path).length === 0) rmdirSync(path);
    });
  const staged = [
    ...new Set([...edits.keys(), ...map.keys(), ...map.values()]),
  ];
  git(
    root,
    ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"],
    `${staged.join("\0")}\0`,
  );
};

if (isDirectRun(import.meta.url)) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { map: { type: "string" }, write: { type: "boolean" } },
  });
  const [planFile] = positionals;
  if (planFile === undefined)
    throw new TypeError("Usage: move.mjs <plan.json> [--write] [--map <file>]");
  const result = restructure({
    entries: parsePlan(readFileSync(planFile, "utf8")),
    files: trackedFiles(repositoryRoot),
    read: textReader(repositoryRoot),
  });
  const problems = [...result.errors, ...result.unresolved];
  problems.forEach((problem) => {
    console.error(problem);
  });
  if (values.map !== undefined)
    writeFileSync(
      values.map,
      `${JSON.stringify([...result.map].toSorted(), undefined, 2)}\n`,
    );
  console.info(
    `${String(result.map.size)} files move, ${String(result.edits.size)} files change.`,
  );
  if (problems.length > 0) {
    console.error("Nothing written: fix the plan or the imports above first.");
    process.exitCode = 1;
  } else if (values.write === true) applyRestructure(repositoryRoot, result);
  else console.info("Dry run: pass --write to apply.");
}
