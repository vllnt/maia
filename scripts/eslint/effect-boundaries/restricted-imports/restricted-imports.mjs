import ts from "typescript";

import { applicationRule } from "../application-rule/index.mjs";
import { effectLink } from "../policy/index.mjs";
import {
  isIdentifierNamed,
  isTypeOnlyClause,
  nodesOf,
  reportAt,
} from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax-rule.mjs").Report} Report
 */

/** Module specifier -> message id. */
const restrictedModules = new Map([
  ["child_process", "childProcess"],
  ["events", "events"],
  ["fs", "fileSystem"],
  ["fs/promises", "fileSystem"],
  ["http", "http"],
  ["https", "http"],
  ["jsonc-parser", "jsoncParser"],
  ["xstate", "xstate"],
]);

/** @param {string} specifier @returns {string | undefined} */
const restrictionOf = (specifier) => {
  const name = specifier.replace(/^node:/u, "");
  if (name.startsWith("xstate/") || name.startsWith("@xstate/"))
    return "xstate";
  return restrictedModules.get(name);
};

/** @param {ts.Node} node */
const isRuntimeLoad = (node) =>
  ts.isCallExpression(node) &&
  (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    isIdentifierNamed(node.expression, "require"));

/**
 * The string literal naming a module the code loads at runtime; type
 * imports and re-exports load nothing.
 * @param {ts.Node} node @returns {ts.Node | undefined}
 */
const loadedModule = (node) => {
  if (ts.isImportDeclaration(node))
    return node.importClause && isTypeOnlyClause(node.importClause)
      ? undefined
      : node.moduleSpecifier;
  if (ts.isExportDeclaration(node))
    return node.isTypeOnly ? undefined : node.moduleSpecifier;
  if (
    ts.isImportEqualsDeclaration(node) &&
    !node.isTypeOnly &&
    ts.isExternalModuleReference(node.moduleReference)
  )
    return node.moduleReference.expression;
  return isRuntimeLoad(node)
    ? /** @type {ts.CallExpression} */ (node).arguments[0]
    : undefined;
};

/** @param {ts.SourceFile} tree @param {ts.Node} node @returns {ReadonlyArray<Report>} */
const inspectNode = (tree, node) => {
  const specifier = loadedModule(node);
  if (specifier === undefined || !ts.isStringLiteralLike(specifier)) return [];
  const messageId = restrictionOf(specifier.text);
  return messageId === undefined
    ? []
    : [
        reportAt(tree, specifier, {
          data: { module: specifier.text },
          messageId,
        }),
      ];
};

/** @param {SyntaxInput} input */
const inspect = ({ tree }) =>
  nodesOf(tree).flatMap((node) => inspectNode(tree, node));

export const restrictedImports = applicationRule({
  description:
    "Application code reaches processes, files, HTTP, events and state machines through Effect services, not Node built-ins, XState or jsonc-parser.",
  inspect,
  messages: {
    childProcess: `Spawn processes with ChildProcess from effect/process and the NodeChildProcessSpawner layer, not {{module}}; only the native process host adapter imports it (${effectLink("imports")}).`,
    events: `Replace {{module}} EventEmitter with PubSub, Queue or Stream from effect (${effectLink("imports")}).`,
    fileSystem: `Use FileSystem from effect with the NodeFileSystem layer, not {{module}}; descriptor-level no-follow access belongs in the secure filesystem adapter (${effectLink("imports")}).`,
    http: `Call HTTP with HttpClient from effect/http, not {{module}}; only the hardened Node API server adapter imports it (${effectLink("imports")}).`,
    jsoncParser: `Do not add {{module}} uses: it leaves with the unwired Node configuration code (D-065); decode JSON with Schema.fromJsonString (${effectLink("imports")}).`,
    xstate: `Do not add {{module}} uses: XState is being replaced by Effect; model the machine as a service with Ref or SubscriptionRef state and Effect.fn transitions (${effectLink("imports")}).`,
  },
  name: "restricted-imports",
});
