import ts from "typescript";

import { effectLink, isAllowedCapability } from "../policy/index.mjs";
import {
  isIdentifierNamed,
  nodesOf,
  reportAt,
  syntaxRule,
} from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../../source-organization/source-file/source-file.mjs").SourceFile} SourceFile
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

/** `import(...)` or `require(...)`. @param {ts.Node | undefined} node */
const isLoadCall = (node) =>
  node !== undefined &&
  ts.isCallExpression(node) &&
  (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    isIdentifierNamed(node.expression, "require"));

/**
 * The literal names the module that an import, a re-export, `import x =
 * require(...)`, `import(...)`, `require(...)` or a type query of
 * `import(...)` loads, type imports and re-exports included.
 * @param {ts.Node} node @returns {node is ts.StringLiteralLike}
 */
const isSqliteSpecifier = (node) => {
  if (!ts.isStringLiteralLike(node) || node.text !== sqliteModule) return false;
  const { parent } = node;
  return (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isExternalModuleReference(parent) ||
    (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) ||
    (isLoadCall(parent) &&
      /** @type {ts.CallExpression} */ (parent).arguments[0] === node)
  );
};

/** @param {SyntaxInput} input */
const inspect = ({ tree }) =>
  nodesOf(tree)
    .filter(isSqliteSpecifier)
    .map((specifier) => reportAt(tree, specifier, "directImport"));

const name = "sqlite-import";

/**
 * The store import ratchet: in the Node, the store's SQLite adapter (the
 * allow-listed storage/transaction helper) is the one module that imports
 * node:sqlite; the lint-policy baseline holds today's other importers and
 * never grows.
 */
export const sqliteImport = syntaxRule({
  applies: isNodeSource,
  description:
    "In services/node/src, only the store's SQLite adapter imports node:sqlite; other modules and testing helpers reach the database through the store. It counts every import, re-export, import() and require() of node:sqlite, type-only ones included; test files are out of scope.",
  exempts: (file, messageId) =>
    isAllowedCapability(file, `${name}/${messageId}`),
  inspect,
  messages: {
    directImport: `Do not import node:sqlite here: take the database from the store (the NodeDatabase service in storage/database) and write through inImmediateTransaction in storage/transaction, the store's SQLite adapter (${effectLink("transactions")}).`,
  },
  name,
});
