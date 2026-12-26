import console from "node:console";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import ts from "typescript";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";

const packageDirectory = join(repositoryRoot, "packages/protocol");

/** The committed list of public names, one record per package export key. */
export const snapshotPath = join(packageDirectory, "public-exports.json");

/** @typedef {Readonly<Record<string, Readonly<Record<string, string>>>>} PublicExports */

/** The source module behind an export's declaration target. @param {string} types */
const sourceEntry = (types) =>
  join(
    packageDirectory,
    types.replace(/^\.\/dist\//u, "src/").replace(/\.d\.ts$/u, ".ts"),
  );

/** @param {ts.Symbol} symbol */
const kindOf = (symbol) =>
  [
    ...(symbol.flags & ts.SymbolFlags.Value ? ["value"] : []),
    ...(symbol.flags & ts.SymbolFlags.Type ? ["type"] : []),
  ].join("+");

/** @param {ReadonlyArray<string>} entries */
const createProtocolProgram = (entries) =>
  ts.createProgram([...entries], {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
  });

/** Sorted `[name, kind]` pairs a module exports. @param {ts.Program} program @param {string} entry */
const exportedNames = (program, entry) => {
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entry);
  const moduleSymbol = source && checker.getSymbolAtLocation(source);
  if (!moduleSymbol) throw new Error(`Cannot read the exports of ${entry}`);
  return checker
    .getExportsOfModule(moduleSymbol)
    .map((symbol) => {
      const target =
        symbol.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(symbol)
          : symbol;
      return /** @type {const} */ ([symbol.getName(), kindOf(target)]);
    })
    .toSorted(([left], [right]) => left.localeCompare(right));
};

/**
 * Every name each package export of @maiaos/protocol publishes, read from the
 * source entries with the TypeScript checker, so a change to the public
 * surface shows up as a snapshot difference.
 * @returns {PublicExports}
 */
export const readPublicExports = () => {
  const manifest =
    /** @type {{ exports: Record<string, { types: string }> }} */ (
      JSON.parse(readFileSync(join(packageDirectory, "package.json"), "utf8"))
    );
  const entries = Object.entries(manifest.exports).map(
    ([key, target]) => /** @type {const} */ ([key, sourceEntry(target.types)]),
  );
  const program = createProtocolProgram(entries.map(([, entry]) => entry));
  return Object.fromEntries(
    entries.map(([key, entry]) => [
      key,
      Object.fromEntries(exportedNames(program, entry)),
    ]),
  );
};

/** @param {PublicExports} exports */
export const serializePublicExports = (exports) =>
  `${JSON.stringify(exports, undefined, 2)}\n`;

if (isDirectRun(import.meta.url)) {
  if (process.argv.slice(2).join(" ") === "--write") {
    writeFileSync(snapshotPath, serializePublicExports(readPublicExports()));
    console.info(`wrote ${snapshotPath}`);
  } else {
    console.error("Usage: protocol-public-exports.mjs --write");
    process.exitCode = 1;
  }
}
