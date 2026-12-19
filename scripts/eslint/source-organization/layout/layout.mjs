import ts from "typescript";

import { policyLink, sourceOrganizationPolicy } from "../policy/index.mjs";
import {
  fileKey,
  isBootstrap,
  isExtensionSource,
  isFrameworkEntry,
  isTestSupport,
  unreadableMessage,
  violation,
  withSiblings,
} from "../source-file/index.mjs";

/**
 * @typedef {import("../source-file/source-file.mjs").SourceFile} SourceFile
 * @typedef {import("../source-file/violation.mjs").RuleInput} RuleInput
 * @typedef {import("../source-file/violation.mjs").SourceRule} SourceRule
 * @typedef {import("../source-file/violation.mjs").Violation} Violation
 */

const genericFolders = new Set(sourceOrganizationPolicy.genericFolderNames);

/** @param {string} text @param {string} filename */
export const exportOnly = (text, filename) => {
  const source = ts.createSourceFile(
    filename,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  return source.statements.every(
    (statement) =>
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.exportClause !== undefined &&
      ts.isNamedExports(statement.exportClause) &&
      statement.exportClause.elements.length > 0,
  );
};

/** @param {SourceFile} source */
export const isGenericFolderPath = (source) =>
  !isFrameworkEntry(source) &&
  source.directories.some((directory) =>
    genericFolders.has(directory.toLowerCase()),
  );

/** @param {RuleInput} input @returns {ReadonlyArray<string>} */
const pathFindings = ({ source, text }) => [
  ...(isGenericFolderPath(source) ? ["generic"] : []),
  ...(source.directories.length === 0 &&
  !isExtensionSource(source) &&
  !["index.test.ts", "index.ts"].includes(source.file)
    ? ["flat"]
    : []),
  ...(source.basename === "index.ts" && !exportOnly(text, source.filename)
    ? ["exports"]
    : []),
];

/** @param {SourceFile} source */
const needsSiblings = (source) =>
  source.basename !== "index.ts" &&
  !isFrameworkEntry(source) &&
  !isBootstrap(source) &&
  !isTestSupport(source) &&
  !isExtensionSource(source);

/** @param {SourceFile} source @param {ReadonlyArray<SourceFile>} siblings @returns {ReadonlyArray<string>} */
const siblingFindings = (source, siblings) => {
  if (source.name.test)
    return siblings.some(({ name }) => !name.test) ? [] : ["orphan"];
  return [
    ...(siblings.some(({ basename }) => basename === "index.ts")
      ? []
      : ["entry"]),
    ...(siblings.some(({ name }) => name.test) ? [] : ["tests"]),
  ];
};

/** @param {RuleInput} input @returns {ReadonlyArray<Violation>} */
const check = (input) => {
  const { source } = input;
  const own = pathFindings(input);
  /** @param {ReadonlyArray<string>} messageIds */
  const report = (messageIds) =>
    violation(
      fileKey(source),
      messageIds.map((messageId) => ({ messageId })),
    );
  if (!needsSiblings(source)) return report(own);
  return withSiblings(
    input,
    (siblings) => report([...own, ...siblingFindings(source, siblings)]),
    report(own),
  );
};

/** @type {SourceRule} */
export const layout = {
  check,
  description:
    "Scopes own their sources: no flat src root, no generic folders, export-only indexes, and a public entry and colocated tests in every implementation folder.",
  messages: {
    entry: `Add an export-only index.ts public entry to this scope folder (${policyLink("scopes")}).`,
    exports: `Keep index.ts to explicit named re-exports from module sources; move declarations and logic into a named module (${policyLink("indexes")}).`,
    flat: `Move this file into its owning scope folder; only index.ts and index.test.ts belong at the source root (${policyLink("scopes")}).`,
    generic: `Rename this generic folder after the responsibility it owns, and keep tests beside their code (${policyLink("naming")}).`,
    orphan: `Move this test beside the implementation or index.ts it verifies (${policyLink("tests")}).`,
    tests: `Add a colocated .test file that verifies this scope (${policyLink("tests")}).`,
    unreadable: unreadableMessage,
  },
  name: "layout",
};
