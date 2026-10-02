import ts from "typescript";

import {
  declaredNames,
  functionName,
  importBindings,
  isIdentifierNamed,
  isMemberOf,
  isTestSource,
  nodesOf,
  readsGlobal,
  reportAt,
  syntaxRule,
} from "../../effect-boundaries/index.mjs";
import { testLink, testQualityPolicy } from "../policy/index.mjs";

/**
 * @typedef {import("../../effect-boundaries/syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../../effect-boundaries/syntax/syntax-rule.mjs").Report} Report
 */

const timers = new Set(["setInterval", "setTimeout"]);
const timerModules = new Set(["node:timers/promises", "timers/promises"]);

/** A global `setTimeout(...)` or `setInterval(...)`, also through globalThis. @param {ts.CallExpression} node @param {ReadonlySet<string>} declared */
const timerName = (node, declared) => {
  const callee = node.expression;
  if (ts.isIdentifier(callee))
    return timers.has(callee.text) && readsGlobal(callee, declared)
      ? callee.text
      : undefined;
  return ts.isPropertyAccessExpression(callee) &&
    timers.has(callee.name.text) &&
    (isMemberOf(callee, "globalThis", callee.name.text) ||
      isMemberOf(callee, "window", callee.name.text))
    ? callee.name.text
    : undefined;
};

/** @param {string | undefined} name */
const isGuardName = (name) =>
  name !== undefined && testQualityPolicy.hangGuardName.test(name);

/** The binding that holds a timer handle: `const x = setTimeout(...)` or `x = setTimeout(...)`. @param {ts.Node} node */
const handleName = (node) => {
  const { parent } = node;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name))
    return parent.name.text;
  return ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(parent.left)
    ? parent.left.text
    : undefined;
};

/** A function around the node whose name marks a hang guard. @param {ts.Node | undefined} node @returns {boolean} */
const insideGuardFunction = (node) =>
  node !== undefined &&
  !ts.isSourceFile(node) &&
  ((ts.isFunctionLike(node) && isGuardName(functionName(node))) ||
    insideGuardFunction(node.parent));

/** A named hang guard: its handle or a function around it says so. @param {ts.Node} node */
const isHangGuard = (node) =>
  isGuardName(handleName(node)) || insideGuardFunction(node.parent);

/** @param {ts.SourceFile} tree */
const importsEffect = (tree) =>
  [...importBindings(tree).values()].some(
    ({ module }) =>
      module === "effect" ||
      module.startsWith("effect/") ||
      module.startsWith("@effect/"),
  );

/**
 * @param {ts.SourceFile} tree @param {ts.Node} node
 * @param {Readonly<{ declared: ReadonlySet<string>; effect: boolean }>} context
 * @returns {ReadonlyArray<Report>}
 */
const inspectNode = (tree, node, { declared, effect }) => {
  if (
    ts.isImportDeclaration(node) &&
    ts.isStringLiteral(node.moduleSpecifier) &&
    timerModules.has(node.moduleSpecifier.text)
  )
    return [
      reportAt(tree, node.moduleSpecifier, {
        data: { module: node.moduleSpecifier.text },
        messageId: "timerPromises",
      }),
    ];
  if (!ts.isCallExpression(node)) return [];
  if (
    effect &&
    ts.isPropertyAccessExpression(node.expression) &&
    isIdentifierNamed(node.expression.expression, "vi") &&
    node.expression.name.text === "useFakeTimers"
  )
    return [reportAt(tree, node, "fakeTimers")];
  const name = timerName(node, declared);
  return name === undefined || isHangGuard(node)
    ? []
    : [reportAt(tree, node, { data: { name }, messageId: "sleep" })];
};

/** @param {SyntaxInput} input */
const inspect = ({ tree }) => {
  const context = {
    declared: declaredNames(tree),
    effect: importsEffect(tree),
  };
  return nodesOf(tree).flatMap((node) => inspectNode(tree, node, context));
};

export const testSleep = syntaxRule({
  applies: isTestSource,
  description:
    "Tests wait on events or a virtual clock, never on wall-clock sleeps; a timer is allowed only as a named hang guard.",
  inspect,
  messages: {
    fakeTimers: `Do not mix vi.useFakeTimers with Effect: run the program under TestClock (it.effect with TestClock.adjust) (${testLink("time")}).`,
    sleep: `Do not sequence a test with {{name}}: wait on the event itself (Deferred, Latch, a stream line, child IPC) or advance TestClock; a timer that only bounds a hang belongs in a helper or handle named for it, such as withDeadline (${testLink("time")}).`,
    timerPromises: `Do not sleep through {{module}}: wait on the event itself (Deferred, Latch, a stream line, child IPC) or advance TestClock (${testLink("time")}).`,
  },
  name: "test-sleep",
});
