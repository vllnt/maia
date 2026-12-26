import console from "node:console";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import ts from "typescript";

import { runRepositoryGit } from "../../../lib/process.mjs";
import { foldersOf } from "../../../quality/gate-checks/path-references.mjs";
import { isDirectRun, repositoryRoot } from "../../environment.mjs";
import { resolveSpecifier } from "../rewrite/imports.mjs";
import { findSpecifiers } from "../rewrite/specifiers.mjs";

/**
 * The public surface of every published workspace package, as the build
 * emits it, so a move proves it changed nothing a consumer sees:
 *
 * - every entry its manifest names (each `exports` condition, at any depth,
 *   and `bin`, `main` and `types`), as the source file behind it; the
 *   conditions of one export must name one source;
 * - every JavaScript and declaration file the package's `tsconfig.build.json`
 *   emits, as a hash of its text. The hash reads each relative path in it
 *   as the file it resolves to, so a pure move hashes the same, while a dropped
 *   runtime export (`export type`), a changed type or a changed signature
 *   does not.
 *
 * After a move, `--map` reads the codemod's path map, so each file keeps
 * the key of its path before the move. The build fails closed: a type error stops
 * the proof, so build the packages a published package depends on first.
 *
 *   node scripts/dev/restructure/proof/public-surface.mjs --write <file>                    before a move
 *   node scripts/dev/restructure/proof/public-surface.mjs --compare <file> --map <map.json> after it
 */

/**
 * @typedef {Readonly<{ entries: Readonly<Record<string, string>>; files: Readonly<Record<string, string>> }>} PackageSurface
 *   `entries`: the source behind each manifest entry; `files`: each emitted file's hash
 * @typedef {Readonly<Record<string, PackageSurface>>} PublicSurface by package name
 * @typedef {Readonly<{ canonical: (path: string) => string; root: string; tree: import("../rewrite/imports.mjs").Tree }>} Context
 */

const workspaceFolders = ["apps", "packages", "services"];
// The sources a built file can come from, by its extension: a bundle's
// `.mjs` entry may be a `.ts` file.
const sourcesOf =
  /** @type {Readonly<Record<string, ReadonlyArray<string>>>} */ ({
    ".cjs": [".cts", ".ts"],
    ".d.cts": [".cts"],
    ".d.mts": [".mts"],
    ".d.ts": [".ts", ".tsx"],
    ".js": [".ts", ".tsx"],
    ".mjs": [".mts", ".ts"],
  });

/** @param {string} path */
const outputExtension = (path) =>
  /\.d\.[cm]?ts$|\.[cm]?js$/u.exec(path)?.[0] ?? "";

/**
 * @typedef {Readonly<{ bin?: unknown; exports?: unknown; main?: unknown; name: string; private?: boolean; types?: unknown }>} Manifest
 */

/**
 * Every published workspace package: its name, folder and manifest.
 * @param {string} root
 * @returns {ReadonlyArray<Readonly<{ folder: string; manifest: Manifest }>>}
 */
export const publishedPackages = (root) =>
  workspaceFolders
    .flatMap((group) =>
      existsSync(join(root, group))
        ? readdirSync(join(root, group)).map((name) => `${group}/${name}`)
        : [],
    )
    .flatMap((folder) => {
      const file = join(root, folder, "package.json");
      if (!existsSync(file)) return [];
      const manifest = /** @type {Manifest} */ (
        JSON.parse(readFileSync(file, "utf8"))
      );
      const entries = [
        manifest.exports,
        manifest.bin,
        manifest.main,
        manifest.types,
      ];
      return manifest.private === true ||
        entries.every((entry) => entry === undefined)
        ? []
        : [{ folder, manifest }];
    });

/**
 * The paths an `exports` field names, keyed by their place in it, in groups:
 * the conditions of one subpath (`types`, `import`, `default`) form a group.
 * @param {string} key @param {unknown} value
 * @returns {ReadonlyArray<ReadonlyArray<readonly [string, string]>>}
 */
const conditionGroups = (key, value) => {
  if (typeof value === "string") return [[[key, value]]];
  if (Array.isArray(value))
    return value.flatMap((item, index) =>
      conditionGroups(`${key}[${String(index)}]`, item),
    );
  if (typeof value !== "object" || value === null) return [];
  const fields = Object.entries(value);
  if (fields.some(([field]) => field.startsWith(".")))
    return fields.flatMap(([field, item]) =>
      conditionGroups(`${key}["${field}"]`, item),
    );
  // Every condition under one subpath, at any depth, names one source.
  const leaves = fields.flatMap(([field, item]) =>
    conditionGroups(`${key}.${field}`, item).flat(),
  );
  return leaves.length === 0 ? [] : [leaves];
};

/**
 * Every path a manifest names as an entry, in groups that must name one
 * source: each export's conditions, each command, `main` and `types`.
 * @param {Manifest} manifest
 * @returns {ReadonlyArray<ReadonlyArray<readonly [string, string]>>}
 */
const entryGroups = ({ bin, exports, main, types }) => [
  ...conditionGroups("exports", exports),
  ...(typeof bin === "string"
    ? [[/** @type {const} */ (["bin", bin])]]
    : Object.entries(
        typeof bin === "object" && bin !== null ? bin : {},
      ).flatMap(([name, path]) =>
        typeof path === "string"
          ? [[/** @type {const} */ ([`bin.${name}`, path])]]
          : [],
      )),
  ...(typeof main === "string"
    ? [[/** @type {const} */ (["main", main])]]
    : []),
  ...(typeof types === "string"
    ? [[/** @type {const} */ (["types", types])]]
    : []),
];

/**
 * The source file behind a manifest path: the file itself when git
 * tracks it, or the source the build compiles into it.
 * @param {Readonly<{ folder: string; options: ts.CompilerOptions; path: string }>} entry
 * @param {Context} context
 */
const sourceOf = ({ folder, options, path }, { root, tree }) => {
  const target = posix.normalize(posix.join(folder, path));
  if (tree.files.has(target)) return target;
  const outDirectory = toRepository(root, options.outDir ?? "");
  const rootDirectory = toRepository(root, options.rootDir ?? "");
  if (!target.startsWith(`${outDirectory}/`)) return;
  const extension = outputExtension(target);
  const stem =
    rootDirectory +
    target.slice(outDirectory.length, target.length - extension.length);
  return (sourcesOf[extension] ?? [])
    .map((source) => stem + source)
    .find((source) => tree.files.has(source));
};

/** @param {string} root @param {string} path */
const toRepository = (root, path) => relative(root, path).split(sep).join("/");

/**
 * The source behind each manifest entry, by field path.
 * @param {Readonly<{ folder: string; manifest: Manifest }>} published @param {Context} context @param {ts.CompilerOptions} options
 */
const entriesOf = ({ folder, manifest }, context, options) => {
  return Object.fromEntries(
    entryGroups(manifest).flatMap((group) => {
      const sources = group.map(([key, path]) => {
        const source = sourceOf({ folder, options, path }, context);
        if (source === undefined)
          throw new Error(
            `${manifest.name}: ${key} "${path}" names no source file`,
          );
        return /** @type {const} */ ([key, context.canonical(source)]);
      });
      if (new Set(sources.map(([, source]) => source)).size > 1)
        throw new Error(
          `${manifest.name}: the conditions of ${group[0]?.[0] ?? ""} name different sources: ${sources.map(([key, source]) => `${key} ${source}`).join(", ")}`,
        );
      return sources;
    }),
  );
};

/**
 * An emitted file's text with each relative path it resolves written as the
 * canonical path of its target, read from the source file's folder.
 * @param {Readonly<{ output: string; source: string; text: string }>} emitted
 * @param {Context} context
 */
const normalized = ({ output, source, text }, { canonical, tree }) => {
  const found = findSpecifiers(output, text);
  /** @param {string} path */
  const resolved = (path) => {
    const target = resolveSpecifier(source, path, tree);
    return target === undefined
      ? undefined
      : `<${target.form.form}:${canonical(target.target)}>`;
  };
  const edits = [
    ...found.literals.map((literal) => ({
      ...literal,
      next: resolved(literal.text),
    })),
    ...found.hops.map((hop) => ({
      ...hop,
      next: resolved(posix.join(".", ...hop.segments)),
    })),
  ].toSorted((left, right) => right.start - left.start);
  return edits.reduce(
    (current, { end, next, start }) =>
      next === undefined
        ? current
        : current.slice(0, start) + next + current.slice(end),
    text,
  );
};

/**
 * A package's build configuration: `tsconfig.build.json`, else
 * `tsconfig.json`.
 * @param {string} root @param {string} folder
 */
const buildConfig = (root, folder) => {
  const build = join(root, folder, "tsconfig.build.json");
  const config = existsSync(build)
    ? build
    : join(root, folder, "tsconfig.json");
  const parsed = ts.getParsedCommandLineOfConfigFile(
    config,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(
          ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
        );
      },
    },
  );
  if (parsed === undefined) throw new Error(`${config}: no configuration`);
  return parsed;
};

/**
 * The compiler options and program of a package's build.
 * @param {string} root @param {string} folder
 */
const buildProgram = (root, folder) => {
  const parsed = buildConfig(root, folder);
  const options = {
    ...parsed.options,
    composite: false,
    declaration: true,
    declarationMap: false,
    emitDeclarationOnly: false,
    incremental: false,
    inlineSourceMap: false,
    noEmit: false,
    // A move rewrites repository paths inside comments, so the surface leaves
    // comments out. This also hides a changed or removed JSDoc tag.
    removeComments: true,
    sourceMap: false,
  };
  const program = ts.createProgram({ options, rootNames: parsed.fileNames });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length > 0)
    throw new Error(
      `${folder}: the build has type errors; build its dependencies first.\n${ts.formatDiagnostics(
        diagnostics.slice(0, 5),
        {
          getCanonicalFileName: (name) => name,
          getCurrentDirectory: () => root,
          getNewLine: () => "\n",
        },
      )}`,
    );
  return { options, program };
};

/**
 * Each emitted file's hash, keyed by its canonical source and extension.
 * @param {ts.Program} program @param {Context} context
 */
const emittedFiles = (program, context) => {
  /** @type {Array<readonly [string, string]>} */
  const files = [];
  program.emit(undefined, (output, text, ...rest) => {
    const [first] = rest[2] ?? [];
    if (first === undefined) return;
    const source = toRepository(context.root, first.fileName);
    const digest = createHash("sha256")
      .update(normalized({ output, source, text }, context))
      .digest("hex");
    files.push([
      `${context.canonical(source)} ${outputExtension(output)}`,
      digest,
    ]);
  });
  return Object.fromEntries(
    files.toSorted(([left], [right]) => left.localeCompare(right)),
  );
};

/**
 * A path's place before the move, from the codemod's path map: a moved
 * file's old path, or a folder's, read from a file under it that kept its
 * place inside the folder (not a renamed file or a test moved into `test/`).
 * @param {ReadonlyArray<readonly [string, string]>} pairs `[from, to]`
 * @returns {(path: string) => string}
 */
export const beforeTheMove = (pairs) => {
  const back = new Map(pairs.map(([from, to]) => [to, from]));
  return (path) => {
    const file = back.get(path);
    if (file !== undefined) return file;
    const inside = pairs.find(
      ([from, to]) =>
        to.startsWith(`${path}/`) && from.endsWith(to.slice(path.length)),
    );
    if (inside === undefined) return path;
    const [from, to] = inside;
    return from.slice(0, from.length - (to.length - path.length));
  };
};

/** Every file Git tracks or would add under `root`. @param {string} root */
const workingFiles = (root) => {
  const result = runRepositoryGit({
    arguments: ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    cwd: root,
  });
  if (result.status !== 0) throw new Error(`git ls-files: ${result.stderr}`);
  return result.stdout
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(root, file)));
};

/**
 * Every published package's entries and emitted files.
 * @param {string} root @param {(path: string) => string} [canonical]
 * @returns {PublicSurface}
 */
export const readPublicSurface = (root, canonical = (path) => path) => {
  const files = workingFiles(root);
  const context = {
    canonical,
    root,
    tree: { files: new Set(files), folders: foldersOf(files) },
  };
  return Object.fromEntries(
    publishedPackages(root).map((published) => {
      const { options, program } = buildProgram(root, published.folder);
      return [
        published.manifest.name,
        {
          entries: entriesOf(published, context, options),
          files: emittedFiles(program, context),
        },
      ];
    }),
  );
};

/**
 * Every difference between two records, one line each.
 * @param {string} label @param {Readonly<Record<string, string>>} before @param {Readonly<Record<string, string>>} after
 */
const recordDifferences = (label, before, after) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .toSorted()
    .flatMap((key) => {
      const was = before[key];
      const is = after[key];
      if (was === is) return [];
      if (was === undefined) return [`${label} ${key}: added`];
      if (is === undefined) return [`${label} ${key}: removed`];
      return [`${label} ${key}: changed`];
    });

/**
 * Pure: every difference between two surfaces, one line each.
 * @param {PublicSurface} before @param {PublicSurface} after @returns {ReadonlyArray<string>}
 */
export const compareSurfaces = (before, after) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .toSorted()
    .flatMap((name) => {
      const left = before[name];
      const right = after[name];
      if (left === undefined) return [`${name}: package added`];
      if (right === undefined) return [`${name}: package removed`];
      return [
        ...recordDifferences(`${name} entry`, left.entries, right.entries),
        ...recordDifferences(`${name} emits`, left.files, right.files),
      ];
    });

if (isDirectRun(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      compare: { type: "string" },
      map: { type: "string" },
      write: { type: "string" },
    },
  });
  if (values.write !== undefined) {
    writeFileSync(
      values.write,
      `${JSON.stringify(readPublicSurface(repositoryRoot), undefined, 2)}\n`,
    );
    console.info(`Wrote the public surface to ${values.write}.`);
  } else if (values.compare === undefined) {
    console.error(
      "Usage: public-surface.mjs --write <file> | --compare <file> [--map <map.json>]",
    );
    process.exitCode = 2;
  } else {
    const before = /** @type {PublicSurface} */ (
      JSON.parse(readFileSync(values.compare, "utf8"))
    );
    const pairs = /** @type {ReadonlyArray<readonly [string, string]>} */ (
      values.map === undefined
        ? []
        : JSON.parse(readFileSync(values.map, "utf8"))
    );
    const differences = compareSurfaces(
      before,
      readPublicSurface(repositoryRoot, beforeTheMove(pairs)),
    );
    differences.forEach((difference) => {
      console.error(difference);
    });
    if (differences.length > 0) process.exitCode = 1;
    else console.info("The public surface is unchanged.");
  }
}
