import ts from "typescript";

import { applicationRule } from "../application-rule/index.mjs";
import { effectLink } from "../policy/index.mjs";
import {
  declaredNames,
  importBindings,
  isGlobalMember,
  isIdentifierNamed,
  nodesOf,
  reportAt,
} from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax.mjs").ImportBinding} ImportBinding
 */

const consoleModules = new Set(["console", "node:console"]);

/**
 * The global console, `globalThis.console`, or the node:console module under
 * any local name; a local binding named `console` is something else.
 * @param {ts.Expression} object
 * @param {Readonly<{ declared: ReadonlySet<string>; imports: ReadonlyMap<string, ImportBinding> }>} names
 */
const isConsole = (object, { declared, imports }) => {
  if (isGlobalMember(object, "console")) return true;
  if (!ts.isIdentifier(object)) return false;
  const binding = imports.get(object.text);
  if (binding !== undefined) return consoleModules.has(binding.module);
  return isIdentifierNamed(object, "console") && !declared.has("console");
};

/** @param {SyntaxInput} input */
const inspect = ({ tree }) => {
  const names = {
    declared: declaredNames(tree),
    imports: importBindings(tree),
  };
  return nodesOf(tree).flatMap((node) =>
    ts.isPropertyAccessExpression(node) && isConsole(node.expression, names)
      ? [
          reportAt(tree, node, {
            data: { method: node.name.text },
            messageId: "console",
          }),
        ]
      : [],
  );
};

export const consoleOutput = applicationRule({
  description:
    "Application code logs through Effect's Logger and writes user output through an Effect service, never the console.",
  inspect,
  messages: {
    console: `Replace console.{{method}} with Effect.log, Effect.logWarning or Effect.logError under a Logger layer; write command output through the Console service or the owning output service (${effectLink("console")}).`,
  },
  name: "console-output",
});
