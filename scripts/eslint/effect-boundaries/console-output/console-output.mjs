import ts from "typescript";

import { applicationRule } from "../application-rule/index.mjs";
import { effectLink } from "../policy/index.mjs";
import {
  bindingScopes,
  importBindings,
  isGlobalObject,
  nodesOf,
  readsGlobal,
  reportAt,
} from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax-rule.mjs").Report} Report
 * @typedef {import("../syntax/syntax.mjs").BindingScopes} BindingScopes
 * @typedef {import("../syntax/syntax.mjs").ImportBinding} ImportBinding
 * @typedef {Readonly<{ imports: ReadonlyMap<string, ImportBinding>; scopes: BindingScopes }>} Names
 */

const consoleModules = new Set(["console", "node:console"]);

/**
 * The global console (unless a scope shadows it), `globalThis.console`, or
 * the node:console module under any local name.
 * @param {ts.Expression} object @param {Names} names
 */
const isConsole = (object, { imports, scopes }) =>
  isGlobalObject(object, "console", scopes) ||
  (ts.isIdentifier(object) &&
    consoleModules.has(imports.get(object.text)?.module ?? ""));

/** @param {ts.SourceFile} tree @param {ts.Node} node @param {Names} names @returns {ReadonlyArray<Report>} */
const inspectNode = (tree, node, names) => {
  if (ts.isPropertyAccessExpression(node))
    return isConsole(node.expression, names)
      ? [
          reportAt(tree, node, {
            data: { method: node.name.text },
            messageId: "console",
          }),
        ]
      : [];
  // The console held or destructured as a value, as in `const { log } = console`.
  return ts.isIdentifier(node) &&
    node.text === "console" &&
    !(
      ts.isPropertyAccessExpression(node.parent) &&
      node.parent.expression === node
    ) &&
    readsGlobal(node, names.scopes)
    ? [reportAt(tree, node, "consoleObject")]
    : [];
};

/** @param {SyntaxInput} input */
const inspect = ({ tree }) => {
  const names = { imports: importBindings(tree), scopes: bindingScopes(tree) };
  return nodesOf(tree).flatMap((node) => inspectNode(tree, node, names));
};

export const consoleOutput = applicationRule({
  description:
    "Application code logs through Effect's Logger and writes user output through an Effect service, never the console.",
  inspect,
  messages: {
    console: `Replace console.{{method}} with Effect.log, Effect.logWarning or Effect.logError under a Logger layer; write command output through the Console service or the owning output service (${effectLink("console")}).`,
    consoleObject: `Do not hold or destructure the console: log with Effect.log, Effect.logWarning or Effect.logError under a Logger layer, and write command output through the Console service (${effectLink("console")}).`,
  },
  name: "console-output",
});
