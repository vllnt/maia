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

/**
 * The node:fs primitives Effect's FileSystem lacks: no-follow and other raw
 * open flags with the descriptors they return, lstat, bigint descriptor
 * identity, directory handles, the executable access check and the free-space
 * query. An
 * allow-listed secure filesystem adapter may import them; nothing else may.
 */
const secureFileSystemPrimitives = new Set([
  "access",
  "accessSync",
  "close",
  "closeSync",
  "constants",
  "fstat",
  "fstatSync",
  "lstat",
  "lstatSync",
  "open",
  "openSync",
  "opendir",
  "opendirSync",
  "read",
  "readSync",
  "statfs",
  "statfsSync",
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
 * @typedef {ts.ImportSpecifier | ts.ExportSpecifier} Specifier
 * @typedef {Readonly<{ names?: ReadonlyArray<Specifier>; specifier: ts.Node; whole?: true }>} RuntimeLoad
 */

/**
 * The value names a named import or re-export loads. When every name is a
 * type the compiler removes the statement (the repository does not set
 * verbatimModuleSyntax), so it loads nothing.
 * @param {ts.Node} specifier @param {ts.NamedImportBindings | ts.NamedExportBindings | undefined} bindings
 * @returns {RuntimeLoad | undefined}
 */
const namedLoad = (specifier, bindings) => {
  if (
    bindings === undefined ||
    !(ts.isNamedImports(bindings) || ts.isNamedExports(bindings))
  )
    return { specifier };
  /** @type {ReadonlyArray<Specifier>} */
  const names = bindings.elements.filter((element) => !element.isTypeOnly);
  return names.length === 0 ? undefined : { names, specifier };
};

/**
 * Where a node loads a module at runtime: the module literal, and the value
 * names it takes when it lists them. Type imports and type re-exports load
 * nothing.
 * @param {ts.Node} node @returns {RuntimeLoad | undefined}
 */
const runtimeLoad = (node) => {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (clause && isTypeOnlyClause(clause)) return;
    const named = namedLoad(node.moduleSpecifier, clause?.namedBindings);
    // A default import binds the whole module beside any listed names.
    return clause?.name
      ? { ...named, specifier: node.moduleSpecifier, whole: true }
      : named;
  }
  if (ts.isExportDeclaration(node))
    return node.isTypeOnly || node.moduleSpecifier === undefined
      ? undefined
      : namedLoad(node.moduleSpecifier, node.exportClause);
  if (
    ts.isImportEqualsDeclaration(node) &&
    !node.isTypeOnly &&
    ts.isExternalModuleReference(node.moduleReference)
  )
    return { specifier: node.moduleReference.expression };
  const argument = isRuntimeLoad(node)
    ? /** @type {ts.CallExpression} */ (node).arguments[0]
    : undefined;
  return argument === undefined ? undefined : { specifier: argument };
};

/**
 * One report per named node:fs value, secure primitives apart from plain
 * operations, and one for a whole-module binding.
 * @param {ts.SourceFile} tree @param {ts.StringLiteralLike} specifier @param {RuntimeLoad} load
 * @returns {ReadonlyArray<Report>}
 */
const fileSystemReports = (tree, specifier, { names, whole }) => [
  ...(names === undefined || whole === true
    ? [
        reportAt(tree, specifier, {
          data: { module: specifier.text, name: "imports" },
          messageId: "fileSystem",
        }),
      ]
    : []),
  ...(names ?? []).map((element) => {
    const name = (element.propertyName ?? element.name).text;
    return reportAt(tree, element, {
      data: { module: specifier.text, name },
      messageId: secureFileSystemPrimitives.has(name)
        ? "secureFileSystem"
        : "fileSystem",
    });
  }),
];

/** @param {ts.SourceFile} tree @param {ts.Node} node @returns {ReadonlyArray<Report>} */
const inspectNode = (tree, node) => {
  const load = runtimeLoad(node);
  if (load === undefined || !ts.isStringLiteralLike(load.specifier)) return [];
  const messageId = restrictionOf(load.specifier.text);
  if (messageId === "fileSystem")
    return fileSystemReports(tree, load.specifier, load);
  return messageId === undefined
    ? []
    : [
        reportAt(tree, load.specifier, {
          data: { module: load.specifier.text },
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
    fileSystem: `Use FileSystem from effect with the NodeFileSystem layer instead of {{module}} {{name}} (${effectLink("imports")}).`,
    http: `Call HTTP with HttpClient and serve it with HttpServer from effect/http, not {{module}}; only the hardened Node API servers import it (${effectLink("imports")}).`,
    jsoncParser: `Do not add {{module}} uses: D-065 defers its removal with the unwired Node configuration code; keep new configuration in JSON decoded with Schema.fromJsonString (${effectLink("imports")}).`,
    secureFileSystem: `Keep the node:fs primitive {{name}} from {{module}} inside an allow-listed secure filesystem adapter; Effect's FileSystem has no no-follow open, lstat, bigint descriptor identity, directory handle, executable check or free-space query (${effectLink("adapters")}).`,
    xstate: `Do not add {{module}} uses: XState is being replaced by Effect; model the machine as a service with Ref or SubscriptionRef state and Effect.fn transitions (${effectLink("imports")}).`,
  },
  name: "restricted-imports",
});
