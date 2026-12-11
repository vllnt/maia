import ts from "typescript";

import { effectLink, isAllowedCapability } from "../policy/index.mjs";
import {
  isTypeOnlyClause,
  nodesOf,
  reportAt,
  syntaxRule,
} from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxRule} SyntaxRule
 * @typedef {import("../../source-organization/source-file/source-file.mjs").SourceFile} SourceFile
 * @typedef {"type" | "value"} LoadKind
 */

const sqliteModule = "node:sqlite";

/**
 * Node source other than tests: `testing/` support counts, because a helper
 * that opens its own database bypasses the store as much as a module does.
 * @param {SourceFile} source
 */
const isNodeSource = (source) =>
  source.workspace === "services/node" &&
  source.root === "services/node/src" &&
  !source.name.declaration &&
  !source.name.test;

/** @param {ReadonlyArray<ts.ImportSpecifier | ts.ExportSpecifier>} elements */
const allTypes = (elements) =>
  elements.length > 0 && elements.every((element) => element.isTypeOnly);

/** `import type …`, or named imports that are each `type`. @param {ts.ImportDeclaration} node */
const importsTypes = ({ importClause: clause }) =>
  clause !== undefined &&
  (isTypeOnlyClause(clause) ||
    (clause.name === undefined &&
      clause.namedBindings !== undefined &&
      ts.isNamedImports(clause.namedBindings) &&
      allTypes(clause.namedBindings.elements)));

/** `export type … from`, or named re-exports that are each `type`. @param {ts.ExportDeclaration} node */
const exportsTypes = (node) =>
  node.isTypeOnly ||
  (node.exportClause !== undefined &&
    ts.isNamedExports(node.exportClause) &&
    allTypes(node.exportClause.elements));

/** The literal with any parentheses around it. @param {ts.Node} node @returns {ts.Node} */
const outermost = (node) =>
  ts.isParenthesizedExpression(node.parent) ? outermost(node.parent) : node;

/**
 * What a `node:sqlite` literal loads: a value for a runtime import, re-export
 * or any call that takes it (`import()`, `require`, a `createRequire`
 * result, `process.getBuiltinModule`), a type for an import or re-export
 * of types and a type query of `import(...)`; nothing for other text.
 * @param {ts.Node} node @returns {LoadKind | undefined}
 */
const loadKind = (node) => {
  if (!ts.isStringLiteralLike(node) || node.text !== sqliteModule) return;
  const argument = outermost(node);
  const site = argument.parent;
  if (ts.isCallExpression(site))
    return site.arguments.includes(/** @type {ts.Expression} */ (argument))
      ? "value"
      : undefined;
  if (ts.isImportDeclaration(site))
    return importsTypes(site) ? "type" : "value";
  if (ts.isExportDeclaration(site))
    return exportsTypes(site) ? "type" : "value";
  if (ts.isExternalModuleReference(site))
    return ts.isImportEqualsDeclaration(site.parent) && site.parent.isTypeOnly
      ? "type"
      : "value";
  return ts.isLiteralTypeNode(site) && ts.isImportTypeNode(site.parent)
    ? "type"
    : undefined;
};

/**
 * One rule per load kind, so each keeps its own baseline: a file the ledger
 * holds for a type import fails when it starts loading values.
 * @param {Readonly<{ description: string; kind: LoadKind; message: string; messageId: string; name: string }>} definition
 * @returns {SyntaxRule}
 */
const sqliteRule = ({ description, kind, message, messageId, name }) =>
  syntaxRule({
    applies: isNodeSource,
    description,
    exempts: (file, id) => isAllowedCapability(file, `${name}/${id}`),
    inspect: ({ tree }) =>
      nodesOf(tree)
        .filter((node) => loadKind(node) === kind)
        .map((specifier) => reportAt(tree, specifier, messageId)),
    messages: { [messageId]: message },
    name,
  });

const scope =
  "In services/node/src, testing/ helpers included and test files out of scope";

/** Runtime loads of node:sqlite outside the store's SQLite adapter. */
export const sqliteImport = sqliteRule({
  description: `${scope}, the store's SQLite adapter is the one module that loads node:sqlite: an import or re-export of a value, and any call that takes the literal, such as import(), require(), a createRequire result or process.getBuiltinModule.`,
  kind: "value",
  message: `Do not load node:sqlite here: take the database from the NodeDatabase service in storage/database and write through inImmediateTransaction in storage/transaction, the store's SQLite adapter (${effectLink("sqliteImports")}).`,
  messageId: "directImport",
  name: "sqlite-import",
});

/** Imports of node:sqlite types outside the store's SQLite adapter. */
export const sqliteTypeImport = sqliteRule({
  description: `${scope}, the store's SQLite adapter is the one module that imports node:sqlite types: an import type, a re-export of types and a type query of import("node:sqlite").`,
  kind: "type",
  message: `Do not import node:sqlite types here: type what the store hands you, NodeDatabaseResource from storage/database or a narrower operations type, instead of the raw connection (${effectLink("sqliteImports")}).`,
  messageId: "typeImport",
  name: "sqlite-type-import",
});
