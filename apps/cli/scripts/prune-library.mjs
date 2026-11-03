import { readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import ts from "typescript";

/**
 * The published package exposes one library entry, `dist/index.js` with
 * `dist/index.d.ts`, and the `maia` bundle in `dist/bin`. Every other `tsc`
 * output the entry cannot reach is unreachable for a consumer, so the build
 * removes it instead of packing it. `--check` fails and lists any such file
 * still in `dist`. A directory argument replaces `dist`, for the tests.
 */

const distributionDirectory = fileURLToPath(
  new URL("../dist/", import.meta.url),
);

/** @param {string} directory @returns {ReadonlyArray<string>} */
const listFiles = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listFiles(join(directory, entry.name))
      : [join(directory, entry.name)],
  );

// A dynamic import of no fixed module counts as this empty specifier.
const UNRESOLVABLE = "";

/**
 * The module specifiers a node names itself.
 * @param {ts.Node} node
 * @returns {ReadonlyArray<string>}
 */
const specifiersOf = (node) => {
  if (
    (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
    node.moduleSpecifier !== undefined &&
    ts.isStringLiteral(node.moduleSpecifier)
  ) {
    return [node.moduleSpecifier.text];
  }
  if (
    ts.isImportTypeNode(node) &&
    ts.isLiteralTypeNode(node.argument) &&
    ts.isStringLiteral(node.argument.literal)
  ) {
    return [node.argument.literal.text];
  }
  if (
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword
  ) {
    const [argument] = node.arguments;
    return argument !== undefined &&
      (ts.isStringLiteral(argument) ||
        ts.isNoSubstitutionTemplateLiteral(argument))
      ? [argument.text]
      : [UNRESOLVABLE];
  }
  return [];
};

/** @param {ts.Node} node @returns {ReadonlyArray<string>} */
const specifiersIn = (node) => [
  ...specifiersOf(node),
  ...node.getChildren().flatMap(specifiersIn),
];

/**
 * The files a module imports, and whether it holds a dynamic import that
 * names no fixed module: the closure cannot follow that one, so the check
 * fails instead of guessing.
 * @param {string} path
 * @returns {{ readonly dynamic: boolean, readonly targets: ReadonlyArray<string> }}
 */
const importsOf = (path) => {
  const specifiers = specifiersIn(
    ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    ),
  );
  return {
    dynamic: specifiers.includes(UNRESOLVABLE),
    targets: specifiers
      .filter((name) => name.startsWith("."))
      .map((name) => {
        const target = resolve(dirname(path), name);
        return path.endsWith(".d.ts")
          ? target.replace(/\.js$/u, ".d.ts")
          : target;
      }),
  };
};

/** @param {string} path @returns {ReadonlyArray<string>} */
const importedPaths = (path) => importsOf(path).targets;

/**
 * @param {ReadonlyArray<string>} pending
 * @param {ReadonlySet<string>} existing
 * @param {ReadonlySet<string>} reached
 * @returns {ReadonlySet<string>}
 */
const reachableFrom = (pending, existing, reached) => {
  const [path, ...rest] = pending;
  if (path === undefined) return reached;
  return reached.has(path) || !existing.has(path)
    ? reachableFrom(rest, existing, reached)
    : reachableFrom(
        [...rest, ...importedPaths(path)],
        existing,
        new Set([...reached, path]),
      );
};

/**
 * The files the library entry cannot reach, the files it imports that `dist`
 * lacks, and the reached files with a dynamic import of no fixed module.
 * @param {string} directory
 * @returns {{ readonly dynamic: ReadonlyArray<string>, readonly missing: ReadonlyArray<string>, readonly unreachable: ReadonlyArray<string> }}
 */
export const libraryClosure = (directory) => {
  const root = resolve(directory);
  const binDirectory = join(root, "bin");
  const modules = new Set(
    listFiles(root).filter(
      (path) =>
        /\.(?:js|d\.ts)$/u.test(path) && !path.startsWith(`${binDirectory}/`),
    ),
  );
  const reached = new Set([
    ...reachableFrom([join(root, "index.js")], modules, new Set()),
    ...reachableFrom([join(root, "index.d.ts")], modules, new Set()),
  ]);
  return {
    dynamic: [...reached].filter((path) => importsOf(path).dynamic).toSorted(),
    missing: [
      ...new Set(
        [...reached]
          .flatMap(importedPaths)
          .filter((path) => !modules.has(path) && !path.endsWith(".json")),
      ),
    ].toSorted(),
    unreachable: [...modules].filter((path) => !reached.has(path)).toSorted(),
  };
};

/**
 * The problems that stop the build from pruning, as text; empty when none.
 * @param {{ readonly dynamic: ReadonlyArray<string>, readonly missing: ReadonlyArray<string> }} closure
 * @param {(paths: ReadonlyArray<string>) => string} names
 */
const blockers = ({ dynamic, missing }, names) =>
  [
    missing.length > 0
      ? `Imported by the library entry but missing:\n${names(missing)}`
      : "",
    dynamic.length > 0
      ? `Dynamic import of no fixed module, which the closure cannot follow:\n${names(dynamic)}`
      : "",
  ]
    .filter((text) => text !== "")
    .join("\n");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const target = process.argv.slice(2).find((flag) => !flag.startsWith("-"));
  const directory =
    target === undefined ? distributionDirectory : resolve(target);
  const closure = libraryClosure(directory);
  const names = (/** @type {ReadonlyArray<string>} */ paths) =>
    paths.map((path) => relative(directory, path)).join("\n");
  const blocked = blockers(closure, names);
  if (blocked !== "") {
    process.stderr.write(`${blocked}\n`);
    process.exitCode = 1;
  } else if (process.argv.includes("--check")) {
    if (closure.unreachable.length > 0) {
      process.stderr.write(
        `Unreachable library files in dist (run the build to prune them):\n${names(closure.unreachable)}\n`,
      );
      process.exitCode = 1;
    }
  } else {
    closure.unreachable.forEach((path) => {
      rmSync(path, { force: true });
      rmSync(`${path}.map`, { force: true });
    });
  }
}
