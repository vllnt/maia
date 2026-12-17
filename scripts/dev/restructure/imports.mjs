import { posix } from "node:path";

/**
 * Rewrites the relative specifiers of one source file after a move: static
 * and dynamic imports, re-exports, `require`, Vitest module mocks and
 * `new URL("./x", import.meta.url)`. It resolves each specifier from the
 * file's old place against the tracked files, the way TypeScript and Node do
 * (`./x.js` to `x.ts`, `./x` to `x.ts` or `x/index.ts`), then writes it again
 * from the file's new place to the target's new place, in the same form: the
 * same extension, or none, or a folder.
 */

// A relative specifier, after the syntax that names a module and its quote.
const specifierPattern =
  /(?<=(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bvi\.(?:mock|doMock|unmock|doUnmock|importActual|importMock)\s*\(\s*|\bnew\s+URL\s*\(\s*)(["']))\.\.?(?:\/[^"'\n]*)?(?=\1)/gu;

/** Source extensions a written `.js`-style extension stands for. */
const compiledFrom =
  /** @type {Readonly<Record<string, ReadonlyArray<string>>>} */ ({
    ".cjs": [".cts", ".d.cts"],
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

/**
 * How a specifier names its target: the file itself (`exact`), the file with
 * a compiled extension (`compiled`), without one (`bare`), its folder's index
 * (`index`), or a folder (`folder`).
 * @typedef {Readonly<{ form: "exact" } | { form: "bare" } | { form: "index" } | { form: "folder" } | { extension: string; form: "compiled" }>} Form
 * @typedef {Readonly<{ form: Form; target: string }>} Resolved
 * @typedef {Readonly<{ files: ReadonlySet<string>; folders: ReadonlySet<string> }>} Tree
 */

/** @param {string} path */
const extensionOf = (path) => /\.[cm]?[jt]sx?$|\.json$/u.exec(path)?.[0] ?? "";

/**
 * Where a relative specifier leads from `file`, among the tracked files.
 * @param {string} file @param {string} specifier @param {Tree} tree
 * @returns {Resolved | undefined}
 */
export const resolveSpecifier = (file, specifier, { files, folders }) => {
  const base = posix
    .normalize(posix.join(posix.dirname(file), specifier))
    .replace(/\/$/u, "");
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
  return folders.has(base)
    ? { form: { form: "folder" }, target: base }
    : undefined;
};

/** The relative specifier from a folder to a path. @param {string} folder @param {string} path */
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
  if (form.form === "exact" || form.form === "folder") return target;
  if (form.form === "index") return posix.dirname(target);
  const stem = target.replace(/\.d\.[cm]?ts$|\.[cm]?[jt]sx?$|\.json$/u, "");
  return form.form === "bare" ? stem : stem + form.extension;
};

/**
 * A folder's new path. A folder that keeps a file stays in place; one whose
 * files all leave moves to their common new parent, and the move splits it
 * (undefined) when they leave for different places.
 * @param {string} folder @param {ReadonlyMap<string, string>} map @param {ReadonlySet<string>} files
 */
const movedFolder = (folder, map, files) => {
  const under = [...files].filter((file) => file.startsWith(`${folder}/`));
  if (under.some((file) => !map.has(file))) return folder;
  const targets = new Set(
    under.map((file) => {
      const target = map.get(file) ?? file;
      const tail = file.slice(folder.length);
      return target.endsWith(tail)
        ? target.slice(0, target.length - tail.length)
        : "";
    }),
  );
  const [only] = targets;
  return targets.size === 1 && only !== "" ? only : undefined;
};

/**
 * @typedef {Readonly<{ changed: number; text: string; unresolved: ReadonlyArray<string> }>} Rewritten
 * @typedef {Readonly<{ file: string; map: ReadonlyMap<string, string>; text: string; tree: Tree }>} RewriteInput
 */

/**
 * What one specifier becomes: its new text, a problem to report, or
 * nothing when it stays as written.
 * @param {RewriteInput} input @param {string} specifier
 * @returns {Readonly<{ next?: string; problem?: string }>}
 */
const rewriteSpecifier = ({ file, map, tree }, specifier) => {
  const destination = map.get(file) ?? file;
  const resolved = resolveSpecifier(file, specifier, tree);
  if (resolved === undefined)
    return destination === file ? {} : { problem: `${file}: ${specifier}` };
  const moved =
    resolved.form.form === "folder"
      ? movedFolder(resolved.target, map, tree.files)
      : (map.get(resolved.target) ?? resolved.target);
  if (moved === undefined)
    return { problem: `${file}: ${specifier} (the move splits that folder)` };
  if (destination === file && moved === resolved.target) return {};
  if (resolved.form.form === "index" && !/\/index\.[^/]+$/u.test(moved))
    return { problem: `${file}: ${specifier} (its index file is renamed)` };
  const slash = specifier.endsWith("/") && specifier.length > 2 ? "/" : "";
  const next =
    relativeTo(posix.dirname(destination), written(resolved.form, moved)) +
    slash;
  return next === specifier ? {} : { next };
};

/**
 * Rewrites one file's relative specifiers for a move map.
 * @param {RewriteInput} input @returns {Rewritten}
 */
export const rewriteImports = (input) => {
  /** @type {Array<string>} */
  const unresolved = [];
  let changed = 0;
  const text = input.text.replaceAll(specifierPattern, (specifier) => {
    const { next, problem } = rewriteSpecifier(input, specifier);
    if (problem !== undefined) unresolved.push(problem);
    if (next === undefined) return specifier;
    changed += 1;
    return next;
  });
  return { changed, text, unresolved };
};
