import { posix } from "node:path";

import { entryFor, intoTestSubfolder } from "../plan.mjs";

import { findSpecifiers } from "./specifiers.mjs";

/**
 * Rewrites the relative paths of one source file after a move, as
 * `specifiers.mjs` finds them in its syntax tree: module specifiers, URLs
 * relative to the module and hops from its folder. It resolves each path from
 * the file's old place against the tracked files, the way TypeScript and Node
 * do (`./x.js` to `x.ts`, `./x` to `x.ts` or `x/index.ts`), then writes it
 * again from the file's new place to the target's new place, in the same
 * form: the same extension, or none, or a folder, with a trailing slash kept.
 *
 * A path into a workspace's build output (`dist/`, `.test-dist/`) follows its
 * source when one moves (`dist/a/b.js` with `src/a/b.ts`), and otherwise
 * keeps its target, so a test moved one folder deeper still reaches it.
 */

/** @typedef {import("../plan.mjs").Plan} Plan */
/**
 * @typedef {Readonly<{ files: ReadonlySet<string>; folders: ReadonlySet<string> }>} Tree
 * @typedef {Readonly<{ map: ReadonlyMap<string, string>; plan: Plan; remaining: ReadonlySet<string>; tree: Tree }>} Move
 *   `remaining`: every folder that holds a file after the move
 */

/** Source extensions a written `.js`-style extension stands for. */
const compiledFrom =
  /** @type {Readonly<Record<string, ReadonlyArray<string>>>} */ ({
    ".cjs": [".cts", ".d.cts"],
    ".d.ts": [".ts", ".tsx"],
    ".js": [".ts", ".tsx", ".d.ts"],
    ".jsx": [".tsx"],
    ".mjs": [".mts", ".d.mts"],
  });
const bareExtensions = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".d.ts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
];
const buildPath =
  /^((?:apps|packages|services)\/[\w.-]+)\/(dist|\.test-dist)(\/.+)?$/u;

/**
 * How a specifier names its target: the file itself (`exact`), the file with
 * a compiled extension (`compiled`), without one (`bare`), its folder's index
 * (`index`), a folder (`folder`), or a build output path (`build`).
 * @typedef {Readonly<{ form: "exact" } | { form: "bare" } | { form: "index" } | { form: "folder" } | { form: "build" } | { extension: string; form: "compiled" }>} Form
 * @typedef {Readonly<{ form: Form; target: string }>} Resolved
 */

/** @param {string} path */
const extensionOf = (path) =>
  /(?:\.d)?\.[cm]?[jt]sx?$|\.json$/u.exec(path)?.[0] ?? "";

/**
 * Where a path from the repository root leads, among the tracked files.
 * @param {string} base @param {Tree} tree @returns {Resolved | undefined}
 */
const resolvePath = (base, { files, folders }) => {
  if (files.has(base)) return { form: { form: "exact" }, target: base };
  const extension = extensionOf(base);
  const stem = base.slice(0, base.length - extension.length);
  const compiled = (compiledFrom[extension] ?? []).find((source) =>
    files.has(stem + source),
  );
  if (compiled !== undefined)
    return { form: { extension, form: "compiled" }, target: stem + compiled };
  const bare = bareExtensions.find((source) => files.has(base + source));
  if (bare !== undefined)
    return { form: { form: "bare" }, target: base + bare };
  const index = bareExtensions.find((source) =>
    files.has(`${base}/index${source}`),
  );
  if (index !== undefined)
    return { form: { form: "index" }, target: `${base}/index${index}` };
  // The repository root is a folder no tracked path lists.
  if (folders.has(base) || base === ".")
    return { form: { form: "folder" }, target: base };
  return buildPath.test(base)
    ? { form: { form: "build" }, target: base }
    : undefined;
};

/**
 * Where a relative specifier leads from `file`, among the tracked files.
 * @param {string} file @param {string} specifier @param {Tree} tree
 */
export const resolveSpecifier = (file, specifier, tree) =>
  resolvePath(
    posix
      .normalize(posix.join(posix.dirname(file), specifier))
      .replace(/\/$/u, ""),
    tree,
  );

/**
 * A folder's new path: the entry that covers it decides, as for a file. A
 * folder the move empties is a problem.
 * @param {string} folder @param {Move} move
 * @returns {Readonly<{ path: string } | { problem: string }>}
 */
const folderTarget = (folder, { plan, remaining }) => {
  const entry = entryFor(plan.moves, folder);
  const path =
    entry === undefined ? folder : entry.to + folder.slice(entry.from.length);
  return remaining.has(path)
    ? { path }
    : { problem: "(no file is left in that folder)" };
};

/**
 * A path's new place by the entry that covers it, for a path no tracked file
 * or folder has: a glob, or a file the build writes.
 * @param {string} path @param {Plan} plan
 */
const entryTarget = (path, plan) => {
  const entry = entryFor(plan.moves, path);
  return entry === undefined
    ? path
    : intoTestSubfolder(
        entry.to + path.slice(entry.from.length),
        plan.testSubfolder,
      );
};

/**
 * A build output path's new path: it follows its source, file or folder.
 * @param {string} path @param {Move} move
 * @returns {Readonly<{ path: string } | { problem: string }>}
 */
const buildTarget = (path, move) => {
  const [, workspace = "", output = "", full = ""] = buildPath.exec(path) ?? [];
  const sourceMap = full.endsWith(".map") ? ".map" : "";
  const rest = full.slice(0, full.length - sourceMap.length);
  const sources = `${workspace}/src`;
  const extension = extensionOf(rest);
  const stem = sources + rest.slice(0, rest.length - extension.length);
  const file = (compiledFrom[extension] ?? [])
    .map((candidate) => stem + candidate)
    .find((candidate) => move.tree.files.has(candidate));
  const moved =
    file === undefined
      ? newPath(sources + full, move)
      : { path: move.map.get(file) ?? file };
  if (!("path" in moved)) return moved;
  if (!moved.path.startsWith(`${sources}/`) && moved.path !== sources)
    return { problem: "(its source leaves the workspace)" };
  const compiled =
    file === undefined
      ? moved.path
      : moved.path.slice(
          0,
          moved.path.length - extensionOf(moved.path).length,
        ) +
        extension +
        sourceMap;
  return { path: `${workspace}/${output}${compiled.slice(sources.length)}` };
};

/**
 * Any repository path's new path: a tracked file's, a folder's, a build
 * output path's, or the covering entry's.
 * @param {string} path @param {Move} move
 * @returns {Readonly<{ path: string } | { problem: string }>}
 */
export const newPath = (path, move) => {
  if (move.tree.files.has(path)) return { path: move.map.get(path) ?? path };
  if (buildPath.test(path)) return buildTarget(path, move);
  if (move.tree.folders.has(path)) return folderTarget(path, move);
  return { path: entryTarget(path, move.plan) };
};

/** The relative path from a folder to a path. @param {string} folder @param {string} path */
const relativeTo = (folder, path) => {
  const relative = posix.relative(folder, path);
  if (relative === "") return ".";
  return relative.startsWith("../") || relative === ".."
    ? relative
    : `./${relative}`;
};

/**
 * The target's new path, written in the specifier's form.
 * @param {Form} form @param {string} target
 */
const written = (form, target) => {
  if (form.form === "index") return posix.dirname(target);
  if (form.form !== "bare" && form.form !== "compiled") return target;
  const stem = target.replace(/\.d\.[cm]?ts$|\.[cm]?[jt]sx?$|\.json$/u, "");
  return form.form === "bare" ? stem : stem + form.extension;
};

/**
 * @typedef {Readonly<{ file: string; move: Move; text: string }>} RewriteInput
 * @typedef {Readonly<{ next?: string; problem?: string; untracked?: boolean }>} Outcome
 *   `untracked`: the path resolves to no tracked file or folder
 */

/**
 * What one specifier becomes: its new text, a problem to report, or
 * nothing when it stays as written.
 * @param {RewriteInput} input @param {string} specifier @returns {Outcome}
 */
const rewriteSpecifier = ({ file, move }, specifier) => {
  const destination = move.map.get(file) ?? file;
  const resolved = resolveSpecifier(file, specifier, move.tree);
  if (resolved === undefined)
    return destination === file ? {} : { problem: specifier, untracked: true };
  const moved = newPath(resolved.target, move);
  if ("problem" in moved) return { problem: `${specifier} ${moved.problem}` };
  if (destination === file && moved.path === resolved.target) return {};
  if (resolved.form.form === "index" && !/\/index\.[^/]+$/u.test(moved.path))
    return { problem: `${specifier} (its index file is renamed)` };
  const relative = relativeTo(
    posix.dirname(destination),
    written(resolved.form, moved.path),
  );
  const next = specifier.endsWith("/") ? `${relative}/` : relative;
  return next === specifier ? {} : { next };
};

/**
 * What one hop from the module's folder becomes, as its new segments.
 * @param {RewriteInput} input @param {ReadonlyArray<string>} segments
 * @returns {Readonly<{ next?: ReadonlyArray<string>; problem?: string; untracked?: boolean }>}
 */
const rewriteHop = (input, segments) => {
  const joined = segments.join("/");
  const { next, problem, untracked } = rewriteSpecifier(
    input,
    joined.startsWith(".") ? joined : `./${joined}`,
  );
  if (next === undefined)
    return problem === undefined
      ? {}
      : { problem, untracked: untracked === true };
  const path = posix.normalize(next);
  if (path === posix.normalize(joined)) return {};
  return { next: segments.length === 1 ? [path] : path.split("/") };
};

/**
 * @typedef {Readonly<{
 *   changed: number;
 *   notices: ReadonlyArray<string>;
 *   text: string;
 *   unresolved: ReadonlyArray<string>;
 * }>} Rewritten
 * @typedef {Readonly<{ end: number; start: number; text: string }>} Edit
 * @typedef {Readonly<{ edits: Array<Edit>; notices: Array<string>; unresolved: Array<string> }>} Report
 */

/** The line a character offset is on. @param {string} text @param {number} offset */
const lineAt = (text, offset) =>
  String(text.slice(0, offset).split("\n").length);

/**
 * Files what one path's rewrite gives: an edit, or a problem. A URL or a hop
 * to a path no tracked file has (one the build or release writes beside the
 * module) stays as written and is a notice, not a problem.
 * @param {RewriteInput} input @param {Report} report
 * @param {Outcome & Readonly<{ isPath: boolean; span: Readonly<{ end: number; start: number }> }>} outcome
 */
const record = (
  { file, text },
  report,
  { isPath, next, problem, span, untracked },
) => {
  const where = `${file}:${lineAt(text, span.start)}`;
  if (problem !== undefined && isPath && untracked === true)
    report.notices.push(
      `${where}: ${problem} names no tracked path; left as written, check it after the move`,
    );
  else if (problem !== undefined)
    report.unresolved.push(`${where}: ${problem}`);
  if (next !== undefined) report.edits.push({ ...span, text: next });
};

/**
 * Files one hop's rewrite, its segments quoted as the call wrote them.
 * @param {RewriteInput} input @param {Report} report
 * @param {import("./specifiers.mjs").Hop} hop
 */
const recordHop = (input, report, hop) => {
  const { next, ...outcome } = rewriteHop(input, hop.segments);
  record(input, report, {
    ...outcome,
    isPath: true,
    ...(next === undefined
      ? {}
      : {
          next: next
            .map((segment) => hop.quote + segment + hop.quote)
            .join(", "),
        }),
    span: hop,
  });
};

/** Applies edits from the end, so each offset still holds. @param {string} text @param {ReadonlyArray<Edit>} edits */
const applyEdits = (text, edits) =>
  edits
    .toSorted((left, right) => right.start - left.start)
    .reduce(
      (current, edit) =>
        current.slice(0, edit.start) + edit.text + current.slice(edit.end),
      text,
    );

/**
 * Rewrites one file's relative paths for a move.
 * @param {RewriteInput} input @returns {Rewritten}
 */
export const rewriteImports = (input) => {
  const { file, move, text } = input;
  const found = findSpecifiers(file, text);
  /** @type {Report} */
  const report = { edits: [], notices: [], unresolved: [] };
  found.literals.forEach((literal) => {
    record(input, report, {
      ...rewriteSpecifier(input, literal.text),
      isPath: literal.kind === "url",
      span: literal,
    });
  });
  found.hops.forEach((hop) => {
    recordHop(input, report, hop);
  });
  const deeper =
    posix.dirname(move.map.get(file) ?? file) !== posix.dirname(file);
  const unfollowed = deeper
    ? found.locations.map(
        (offset) =>
          `${file}:${lineAt(text, offset)}: an import.meta path the codemod cannot follow; check it after the move`,
      )
    : [];
  return {
    changed: report.edits.length,
    notices: [...report.notices, ...unfollowed],
    text: applyEdits(text, report.edits),
    unresolved: report.unresolved,
  };
};
