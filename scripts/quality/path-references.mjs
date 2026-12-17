import console from "node:console";
import { readFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

import { runGit } from "./change-scope.mjs";

/**
 * Path references in configuration and tooling: CI path filters, turbo
 * inputs, tsconfig excludes, package scripts, lint globs, baselines and
 * shard weights name source paths as plain strings. When a file moves,
 * nothing fails: the filter, exclusion or glob stops matching in silence. This
 * check reads every such string that names a workspace source path and fails
 * when it matches no tracked file or folder.
 *
 * It reads two shapes: a repository path (`services/node/src/x.ts`, also
 * after `$TURBO_ROOT$/`) anywhere in a scanned file, and, in a file inside a
 * workspace, a path relative to that workspace (`src/x.ts`, `./src/x.ts`).
 * Globs must match at least one tracked file or folder. Comment lines are
 * skipped: a stale comment misleads but changes no behaviour.
 */

/** Files whose strings the check reads: configuration, CI and tooling, not product sources or tests. @param {string} path */
export const isScanned = (path) =>
  !/(?:^|\/)(?:src|testing|fixtures|third-party|docs)\//u.test(path) &&
  !/\.test\.[cm]?[jt]sx?$|\.mdx?$|(?:^|\/)pnpm-lock\.yaml$/u.test(path) &&
  // The secret scan's allow-list names files that exist in the history
  // alone, on purpose, and a moved fixture fails that scan anyway.
  path !== ".gitleaks.toml" &&
  (path.startsWith(".github/") ||
    /\.(?:json|ya?ml)$/u.test(path) ||
    /(?:^|\/)scripts\//u.test(path) ||
    /(?:^|\/)[^/]*\.config\.(?:[cm]?[jt]s)$/u.test(path));

const workspacePattern = /^((?:apps|packages|services)\/[\w.-]+)\//u;
const pathCharacters = String.raw`[\w.@\-/*?{},\[\]]`;
const repositoryPath = new RegExp(
  String.raw`(?<![\w./-])((?:apps|packages|services)/[\w.-]+/src(?:/${pathCharacters}*|(?![\w.-])))`,
  "gu",
);
const workspacePath = new RegExp(
  String.raw`(?<![\w./-])(?:\./)?(src(?:/${pathCharacters}*|(?![\w.-])))`,
  "gu",
);
const commentLine = /^\s*(?:\/\/|\/\*|\*|#)/u;

/** @typedef {Readonly<{ line: number; path: string; reference: string }>} Reference */

/**
 * Every source path a file's strings name, resolved from the repository root.
 * @param {string} file @param {string} text @returns {ReadonlyArray<Reference>}
 */
export const referencesIn = (file, text) => {
  const workspace = workspacePattern.exec(file)?.[1];
  return text.split("\n").flatMap((raw, index) => {
    if (commentLine.test(raw)) return [];
    // A turbo input names a repository path after `$TURBO_ROOT$/`.
    const content = raw.replaceAll("$TURBO_ROOT$/", " ");
    const line = index + 1;
    const rooted = [...content.matchAll(repositoryPath)].map((match) => ({
      line,
      path: trim(match[1] ?? ""),
      reference: match[1] ?? "",
    }));
    const relative =
      workspace === undefined
        ? []
        : [...content.matchAll(workspacePath)].map((match) => ({
            line,
            path: `${workspace}/${trim(match[1] ?? "")}`,
            reference: match[1] ?? "",
          }));
    return [...rooted, ...relative];
  });
};

/** Drops a trailing separator or sentence mark. @param {string} path */
const trim = (path) => path.replace(/[/.,]+$/u, "");

/**
 * Whether a path, or a glob, names at least one tracked file or folder.
 * @param {string} path
 * @param {Readonly<{ files: ReadonlySet<string>; folders: ReadonlySet<string> }>} tree
 */
export const isNamed = (path, { files, folders }) =>
  /[*?{[]/u.test(path)
    ? [...files, ...folders].some((tracked) => matchesGlob(tracked, path))
    : files.has(path) || folders.has(path);

/** Every folder that holds a tracked file. @param {ReadonlyArray<string>} files */
export const foldersOf = (files) =>
  new Set(
    files.flatMap((file) =>
      file
        .split("/")
        .slice(0, -1)
        .map((_, index, parts) => parts.slice(0, index + 1).join("/")),
    ),
  );

/**
 * Pure: every reference that names nothing, as `file:line: message`.
 * @param {Readonly<{ files: ReadonlyArray<string>; read: (file: string) => string }>} input
 * @returns {ReadonlyArray<string>}
 */
export const checkPathReferences = ({ files, read }) => {
  const tree = { files: new Set(files), folders: foldersOf(files) };
  return files
    .filter((file) => isScanned(file))
    .toSorted()
    .flatMap((file) =>
      referencesIn(file, read(file))
        .filter(({ path }) => !isNamed(path, tree))
        .map(
          ({ line, reference }) =>
            `${file}:${String(line)}: "${reference}" matches no tracked file or folder. If it moved, write its new path; if it is gone, delete the reference.`,
        ),
    );
};

if (isDirectRun(import.meta.url)) {
  const listed = runGit(repositoryRoot, ["ls-files", "-z"]);
  const files = listed.stdout.split("\0").filter((file) => file !== "");
  const findings = checkPathReferences({
    files,
    read: (file) => readFileSync(join(repositoryRoot, file), "utf8"),
  });
  findings.forEach((finding) => {
    console.error(finding);
  });
  if (findings.length > 0) process.exitCode = 1;
  else
    console.info(
      "Path references: every source path named in configuration and tooling exists.",
    );
}
