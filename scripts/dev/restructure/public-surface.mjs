import console from "node:console";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import ts from "typescript";

import { isDirectRun, repositoryRoot } from "../environment.mjs";

/**
 * The public surface of every published workspace package: each export
 * key, each name it exports, the name's kind and a fingerprint of its type,
 * read from the sources with the TypeScript checker. The type text leaves
 * module paths out, so moving files keeps the surface identical, while
 * adding, removing or retyping a public name, or losing an export key's
 * target, changes it.
 *
 *   node scripts/dev/restructure/public-surface.mjs --write <file>    before a move
 *   node scripts/dev/restructure/public-surface.mjs --compare <file>  after it
 *
 * Build the packages a published package depends on first, or their types
 * read as `any`.
 */

/**
 * Each public name's kind and type fingerprint, by name.
 * @typedef {Readonly<Record<string, string>>} Names
 * @typedef {Readonly<Record<string, Names>>} PackageSurface by export key
 * @typedef {Readonly<Record<string, PackageSurface>>} PublicSurface by package name
 */

const workspaceFolders = ["apps", "packages", "services"];
const sourceExtensions = [".ts", ".tsx", ".mts", ".cts"];
const formatFlags = /** @type {ts.TypeFormatFlags} */ (
  ts.TypeFormatFlags.NoTruncation |
    ts.TypeFormatFlags.InTypeAlias |
    ts.TypeFormatFlags.UseFullyQualifiedType
);

/**
 * Every published workspace package, as `[name, folder]`.
 * @param {string} root @returns {ReadonlyArray<readonly [string, string]>}
 */
export const publishedPackages = (root) =>
  workspaceFolders
    .flatMap((group) =>
      existsSync(join(root, group))
        ? readdirSync(join(root, group)).map((name) => join(root, group, name))
        : [],
    )
    .flatMap((folder) => {
      const file = join(folder, "package.json");
      if (!existsSync(file)) return [];
      const manifest =
        /** @type {{ exports?: unknown; name: string; private?: boolean }} */ (
          JSON.parse(readFileSync(file, "utf8"))
        );
      return manifest.private === true || manifest.exports === undefined
        ? []
        : [/** @type {const} */ ([manifest.name, folder])];
    })
    .toSorted(([left], [right]) => left.localeCompare(right));

/**
 * The source file that compiles to `path`: `.ts` when none exists yet.
 * @param {string} folder @param {string} path
 */
const sourceFor = (folder, path) => {
  const stem = join(
    folder,
    path.replace(/^\.\/dist\//u, "src/").replace(/(?:\.d)?\.[cm]?[jt]s$/u, ""),
  );
  return (
    sourceExtensions
      .map((extension) => stem + extension)
      .find((file) => existsSync(file)) ?? `${stem}.ts`
  );
};

/**
 * The source file behind an export target (`./dist/a/b.d.ts` or `.js`),
 * or undefined for a target that is not compiled code.
 * @param {string} folder @param {unknown} target
 */
const sourceOf = (folder, target) => {
  const record = /** @type {Record<string, unknown>} */ (
    typeof target === "object" && target !== null ? target : {}
  );
  const path = [
    typeof target === "string" ? target : undefined,
    record.types,
    record.import,
    record.default,
  ].find(
    (value) =>
      typeof value === "string" && /\.(?:d\.)?[cm]?[jt]s$/u.test(value),
  );
  return typeof path === "string" ? sourceFor(folder, path) : undefined;
};

/** @param {string} folder */
const compilerOptions = (folder) => {
  const config = join(folder, "tsconfig.json");
  const parsed = existsSync(config)
    ? ts.getParsedCommandLineOfConfigFile(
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
      )
    : undefined;
  return {
    ...(parsed?.options ?? {
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      strict: true,
    }),
    noEmit: true,
    skipLibCheck: true,
  };
};

/**
 * Type text without the module paths a checker writes in it:
 * `import("<path>", { with: { "resolution-mode": "import" } }).Name`.
 * @param {string} text
 */
const withoutPaths = (text) =>
  text.replaceAll(/import\("[^"]*"[^)]*\)\./gu, "");

/** @param {string} text */
const fingerprint = (text) =>
  createHash("sha256").update(withoutPaths(text)).digest("hex").slice(0, 16);

/** @param {ts.TypeChecker} checker @param {ts.Type} type */
const typeText = (checker, type) =>
  checker.typeToString(type, undefined, formatFlags);

/** A value's type fingerprint. @param {ts.TypeChecker} checker @param {ts.Symbol} symbol */
const valueFingerprint = (checker, symbol) => {
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
  const type =
    declaration === undefined
      ? checker.getTypeOfSymbol(symbol)
      : checker.getTypeOfSymbolAtLocation(symbol, declaration);
  return fingerprint(typeText(checker, type));
};

/** A type's fingerprint, with its members. @param {ts.TypeChecker} checker @param {ts.Symbol} symbol */
const typeFingerprint = (checker, symbol) => {
  const type = checker.getDeclaredTypeOfSymbol(symbol);
  const members = checker
    .getPropertiesOfType(type)
    .map(
      (property) =>
        `${property.getName()}: ${typeText(checker, checker.getTypeOfSymbol(property))}`,
    );
  return fingerprint([typeText(checker, type), ...members].join("\n"));
};

/**
 * A name's kind and type fingerprint.
 * @param {ts.TypeChecker} checker @param {ts.Symbol} exported
 */
const describe = (checker, exported) => {
  const symbol =
    exported.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(exported)
      : exported;
  const parts = [
    ...(symbol.flags & ts.SymbolFlags.Value
      ? [`value ${valueFingerprint(checker, symbol)}`]
      : []),
    ...(symbol.flags & ts.SymbolFlags.Type
      ? [`type ${typeFingerprint(checker, symbol)}`]
      : []),
  ];
  return parts.length === 0 && symbol.flags & ts.SymbolFlags.Namespace
    ? "namespace"
    : parts.join(" + ");
};

/**
 * A package's export keys with the source file behind each; fails when a
 * key's source file is missing.
 * @param {string} name @param {string} folder
 * @returns {ReadonlyArray<readonly [string, string]>}
 */
const exportSources = (name, folder) => {
  const { exports } = /** @type {{ exports: unknown }} */ (
    JSON.parse(readFileSync(join(folder, "package.json"), "utf8"))
  );
  const keys = /** @type {ReadonlyArray<readonly [string, unknown]>} */ (
    typeof exports === "string"
      ? [[".", exports]]
      : Object.entries(/** @type {object} */ (exports))
  ).flatMap(([key, target]) => {
    const source = sourceOf(folder, target);
    return source === undefined ? [] : [/** @type {const} */ ([key, source])];
  });
  const missing = keys.filter(([, source]) => !existsSync(source));
  if (missing.length > 0)
    throw new Error(
      `${name}: ${missing.map(([key]) => `export "${key}"`).join(", ")} names no source file; a move must rewrite the export map`,
    );
  return keys;
};

/**
 * Each export key's names, kinds and type fingerprints.
 * @param {string} folder @param {ReadonlyArray<readonly [string, string]>} keys
 * @returns {PackageSurface}
 */
const packageSurface = (folder, keys) => {
  const program = ts.createProgram(
    keys.map(([, source]) => source),
    compilerOptions(folder),
  );
  const checker = program.getTypeChecker();
  return Object.fromEntries(
    keys.map(([key, source]) => {
      const file = program.getSourceFile(source);
      const moduleSymbol = file && checker.getSymbolAtLocation(file);
      const names = moduleSymbol
        ? checker.getExportsOfModule(moduleSymbol)
        : [];
      return [
        key,
        Object.fromEntries(
          names
            .map(
              (symbol) =>
                /** @type {const} */ ([
                  symbol.getName(),
                  describe(checker, symbol),
                ]),
            )
            .toSorted(([left], [right]) => left.localeCompare(right)),
        ),
      ];
    }),
  );
};

/**
 * Every published package's export keys, names, kinds and type fingerprints.
 * @param {string} root @returns {PublicSurface}
 */
export const readPublicSurface = (root) =>
  Object.fromEntries(
    publishedPackages(root).map(([name, folder]) => [
      name,
      packageSurface(folder, exportSources(name, folder)),
    ]),
  );

/** Every key of two records, sorted. @param {object} left @param {object} right */
const keysOf = (left, right) =>
  [...new Set([...Object.keys(left), ...Object.keys(right)])].toSorted();

/**
 * Pure: every difference between two surfaces, one line each.
 * @param {PublicSurface} before @param {PublicSurface} after @returns {ReadonlyArray<string>}
 */
export const compareSurfaces = (before, after) => {
  return keysOf(before, after).flatMap((name) => {
    const left = before[name] ?? {};
    const right = after[name] ?? {};
    return keysOf(left, right).flatMap((key) => {
      if (!(key in right)) return [`${name} "${key}": export removed`];
      if (!(key in left)) return [`${name} "${key}": export added`];
      const leftNames = left[key] ?? {};
      const rightNames = right[key] ?? {};
      return keysOf(leftNames, rightNames).flatMap((exported) => {
        const was = leftNames[exported];
        const is = rightNames[exported];
        if (was === is) return [];
        if (was === undefined) return [`${name} "${key}": ${exported} added`];
        if (is === undefined) return [`${name} "${key}": ${exported} removed`];
        return [`${name} "${key}": ${exported} changed (${was} -> ${is})`];
      });
    });
  });
};

if (isDirectRun(import.meta.url)) {
  const { values } = parseArgs({
    options: { compare: { type: "string" }, write: { type: "string" } },
  });
  if (values.write !== undefined) {
    writeFileSync(
      values.write,
      `${JSON.stringify(readPublicSurface(repositoryRoot), undefined, 2)}\n`,
    );
    console.info(`Wrote the public surface to ${values.write}.`);
  } else if (values.compare === undefined) {
    console.error(
      "Usage: public-surface.mjs --write <file> | --compare <file>",
    );
    process.exitCode = 2;
  } else {
    const text = readFileSync(values.compare, "utf8");
    const before = /** @type {PublicSurface} */ (JSON.parse(text));
    const differences = compareSurfaces(
      before,
      readPublicSurface(repositoryRoot),
    );
    differences.forEach((difference) => {
      console.error(difference);
    });
    if (differences.length > 0) process.exitCode = 1;
    else console.info("The public surface is unchanged.");
  }
}
