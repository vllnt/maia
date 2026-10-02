import ts from "typescript";

import { applicationRule } from "../application-rule/index.mjs";
import { effectLink } from "../policy/index.mjs";
import {
  bindingScopes,
  isGlobalMember,
  nodesOf,
  readsGlobal,
  reportAt,
} from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax-rule.mjs").Report} Report
 */

/** Global name -> message id. */
const globalMessages = new Map([
  ["fetch", "fetch"],
  ["queueMicrotask", "microtask"],
  ["setInterval", "timer"],
  ["setTimeout", "timer"],
]);

const timerModules = new Set(["node:timers", "timers"]);

/** `import { setTimeout } from "node:timers"`: the same raw timer under an import. @param {ts.Node} node */
const timerImport = (node) =>
  ts.isImportSpecifier(node) &&
  ts.isStringLiteral(node.parent.parent.parent.moduleSpecifier) &&
  timerModules.has(node.parent.parent.parent.moduleSpecifier.text)
    ? (node.propertyName ?? node.name).text
    : undefined;

/**
 * @param {ts.SourceFile} tree @param {ts.Node} node @param {import("../syntax/syntax.mjs").BindingScopes} scopes
 * @returns {ReadonlyArray<Report>}
 */
const inspectNode = (tree, node, scopes) => {
  const imported = timerImport(node);
  if (imported !== undefined) {
    const messageId = globalMessages.get(imported);
    return messageId === undefined
      ? []
      : [reportAt(tree, node, { data: { name: imported }, messageId })];
  }
  if (ts.isPropertyAccessExpression(node)) {
    const messageId = globalMessages.get(node.name.text);
    return messageId !== undefined && isGlobalMember(node, node.name.text)
      ? [reportAt(tree, node, { data: { name: node.name.text }, messageId })]
      : [];
  }
  if (!ts.isIdentifier(node)) return [];
  const messageId = globalMessages.get(node.text);
  return messageId !== undefined && readsGlobal(node, scopes)
    ? [reportAt(tree, node, { data: { name: node.text }, messageId })]
    : [];
};

/** @param {SyntaxInput} input */
const inspect = ({ tree }) => {
  const scopes = bindingScopes(tree);
  return nodesOf(tree).flatMap((node) => inspectNode(tree, node, scopes));
};

export const rawGlobals = applicationRule({
  description:
    "Application code waits, schedules and fetches through Effect, not raw timers, microtasks or fetch.",
  inspect,
  messages: {
    fetch: `Call HTTP with HttpClient from effect/http (FetchHttpClient layer), not {{name}}, so requests are interruptible and typed (${effectLink("globals")}).`,
    microtask: `Replace {{name}} with Effect.yieldNow or a Deferred, so the work stays supervised (${effectLink("globals")}).`,
    timer: `Replace {{name}} with Effect.sleep, Effect.timeout or a Schedule, which the Clock owns and TestClock can drive (${effectLink("globals")}).`,
  },
  name: "raw-globals",
});
