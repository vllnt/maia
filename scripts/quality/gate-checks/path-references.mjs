import console from "node:console";
import { readFileSync } from "node:fs";
import { join, matchesGlob, posix } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { matchesRootInput, parseScopeLists, runGit } from "../change-scope.mjs";

/**
 * Path references in configuration and tooling: CI path filters, turbo
 * inputs, tsconfig excludes, package scripts, lint globs, baselines and
 * shard weights name source paths as plain strings. When a file moves,
 * nothing fails: the filter, exclusion or glob stops matching in silence. This
 * check reads every such string that names a workspace source path and fails
 * when it matches no tracked file or folder. It also reads every glob of the
 * change-scope path lists, whatever its shape, and fails when it matches no
 * tracked file.
 *
 * It reads three shapes: a repository path (`services/node/src/x.ts`,
 * `scripts/lib/x.mjs`, also after `./` or `$TURBO_ROOT$/`) anywhere in a
 * scanned file; a path relative to the file's folder (`../src/x.ts`,
 * `../../scripts/lib/x.mjs`); and, in a file inside a workspace, a path
 * relative to that workspace (`src/x.ts`, `./src/x.ts`). Globs must match at
 * least one tracked file or folder. The check skips comment lines: a stale
 * comment misleads but changes no behaviour.
 */

/** Configuration, CI and tooling files, not product sources. @param {string} path */
const isTooling = (path) =>
  !/(?:^|\/)(?:src|testing|fixtures|release\/notices|docs)\//u.test(path) &&
  !/\.mdx?$|(?:^|\/)pnpm-lock\.yaml$/u.test(path) &&
  // The secret scan's allow-list names files that exist in the history
  // alone, on purpose, and a moved fixture fails that scan anyway.
  path !== ".gitleaks.toml" &&
  (path.startsWith(".github/") ||
    /\.(?:json|ya?ml)$/u.test(path) ||
    /(?:^|\/)scripts\//u.test(path) ||
    /(?:^|\/)[^/]*\.config\.(?:[cm]?[jt]s)$/u.test(path));

const testFile = /\.test\.[cm]?[jt]sx?$/u;

/** The globs of the path plans of the scope job, which `checkScopeLists` reads whole. */
const scopeListsFile = "scripts/quality/change-scope-paths.json";

// Tests whose lists of source paths are guardrails that pass in silence
// once a path goes stale. Other tests name made-up paths as fixtures.
const guardrailTests = new Set([
  "apps/web/scripts/front/list-rows.test.ts",
  "apps/web/scripts/front/one-ui.test.ts",
]);

/**
 * Files whose strings the check reads: configuration, CI and tooling, and
 * the guardrail tests.
 * @param {string} path
 */
export const isScanned = (path) =>
  path !== scopeListsFile &&
  isTooling(path) &&
  (!testFile.test(path) || guardrailTests.has(path));

/**
 * Files whose workspace-relative paths the restructure codemod rewrites:
 * the scanned files and every test of a workspace's own tooling, so a
 * fixture path that names a moved source moves with it.
 * @param {string} path
 */
export const isRewritten = (path) =>
  isTooling(path) &&
  (!testFile.test(path) ||
    /^(?:apps|packages|services)\/[\w.-]+\/scripts\//u.test(path));

const workspacePattern = /^((?:apps|packages|services)\/[\w.-]+)\//u;
const pathCharacters = String.raw`[\w.@\-/*?{},\[\]]`;
const rootedPath = String.raw`(?:(?:apps|packages|services)/[\w.-]+/src|extensions/(?!(?:coverage|dist|node_modules|scripts)/)[\w-]+/[\w-]+|scripts/(?:lib|fixtures))(?:/${pathCharacters}*|(?![\w.-]))`;
const repositoryPath = new RegExp(
  String.raw`(?<![\w./-])(?:\./)?(${rootedPath})`,
  "gu",
);
const relativePath = new RegExp(
  String.raw`(?<![\w./-])((?:\.\./)+[\w.@-]+(?:/${pathCharacters}*)?)`,
  "gu",
);
const workspacePath = new RegExp(
  String.raw`(?<![\w./-])(?:\./)?(src(?:/${pathCharacters}*|(?![\w.-])))`,
  "gu",
);
const rooted = new RegExp(String.raw`^${rootedPath}$`, "u");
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
    /** @param {RegExp} pattern @param {(path: string) => string} resolve */
    const found = (pattern, resolve) =>
      [...content.matchAll(pattern)].map((match) => {
        const reference = trim(match[1] ?? "");
        return { line, path: resolve(reference), reference };
      });
    return [
      ...found(repositoryPath, (path) => path),
      ...found(relativePath, (path) =>
        posix.normalize(posix.join(posix.dirname(file), path)),
      ).filter(({ path }) => rooted.test(path)),
      ...(workspace === undefined
        ? []
        : found(workspacePath, (path) => `${workspace}/${path}`)),
    ];
  });
};

const openers = new Map([
  ["]", "["],
  ["}", "{"],
]);

/**
 * Drops a trailing separator or sentence mark, and a closing bracket, brace
 * or comma no glob group opened: `[a.ts, b.ts]` in YAML names `b.ts`.
 * @param {string} path @returns {string}
 */
const trim = (path) => {
  const next = path.replace(/[/.,]+$/u, "");
  const closer = next.at(-1) ?? "";
  const opener = openers.get(closer);
  return opener !== undefined &&
    next.split(closer).length > next.split(opener).length
    ? trim(next.slice(0, -1))
    : next;
};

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
 * Pure: every glob of the path plan lists that no tracked file matches, as
 * `file:line: message`. The plan would never run for it, in silence.
 * @param {Readonly<{ files: ReadonlyArray<string>; read: (file: string) => string }>} input
 * @returns {ReadonlyArray<string>}
 */
export const checkScopeLists = ({ files, read }) => {
  if (!files.includes(scopeListsFile)) return [];
  const text = read(scopeListsFile);
  const rows = text.split("\n");
  return Object.entries(parseScopeLists(text)).flatMap(([output, globs]) => {
    const start = rows.findIndex((row) => row.includes(`"${output}":`));
    return globs
      .filter((glob) => !files.some((file) => matchesRootInput(file, glob)))
      .map((glob) => {
        const line =
          rows.findIndex(
            (row, index) => index >= start && row.includes(`"${glob}"`),
          ) + 1;
        return `${scopeListsFile}:${String(line)}: "${glob}" in the ${output} list matches no tracked file. If it moved, write its new path; if it is gone, delete the entry.`;
      });
  });
};

/**
 * Pure: every reference that names nothing, as `file:line: message`.
 * @param {Readonly<{ files: ReadonlyArray<string>; read: (file: string) => string }>} input
 * @returns {ReadonlyArray<string>}
 */
export const checkPathReferences = ({ files, read }) => {
  const tree = { files: new Set(files), folders: foldersOf(files) };
  return [
    ...files
      .filter((file) => isScanned(file))
      .toSorted()
      .flatMap((file) =>
        referencesIn(file, read(file))
          .filter(({ path }) => !isNamed(path, tree))
          .map(
            ({ line, reference }) =>
              `${file}:${String(line)}: "${reference}" matches no tracked file or folder. If it moved, write its new path; if it is gone, delete the reference.`,
          ),
      ),
    ...checkScopeLists({ files, read }),
  ];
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
