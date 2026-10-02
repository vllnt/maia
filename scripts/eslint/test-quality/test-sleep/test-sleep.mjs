import ts from "typescript";

import {
  bindingScopes,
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
 * @typedef {import("../../effect-boundaries/syntax/syntax.mjs").BindingScopes} BindingScopes
 * @typedef {import("../../effect-boundaries/syntax/syntax.mjs").ImportBinding} ImportBinding
 * @typedef {Readonly<{ effect: boolean; imports: ReadonlyMap<string, ImportBinding>; scopes: BindingScopes }>} Context
 */

const timers = new Set(["setInterval", "setTimeout"]);
const timerModules = new Set(["node:timers", "timers"]);
const sleepModules = new Set(["node:timers/promises", "timers/promises"]);

/** @param {ts.Identifier} callee @param {Context} context */
const identifierTimer = (callee, { imports, scopes }) => {
  const binding = imports.get(callee.text);
  if (binding !== undefined)
    return timerModules.has(binding.module) && timers.has(binding.imported)
      ? binding.imported
      : undefined;
  return timers.has(callee.text) && readsGlobal(callee, scopes)
    ? callee.text
    : undefined;
};

/**
 * A wall-clock timer call: the global `setTimeout`/`setInterval` (also
 * through globalThis or window) or one imported from node:timers.
 * @param {ts.CallExpression} node @param {Context} context
 */
const timerName = (node, context) => {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return identifierTimer(callee, context);
  if (!ts.isPropertyAccessExpression(callee) || !timers.has(callee.name.text))
    return;
  const module = ts.isIdentifier(callee.expression)
    ? context.imports.get(callee.expression.text)?.module
    : undefined;
  return isMemberOf(callee, "globalThis", callee.name.text) ||
    isMemberOf(callee, "window", callee.name.text) ||
    timerModules.has(module ?? "")
    ? callee.name.text
    : undefined;
};

/** @param {string | undefined} name */
const isGuardName = (name) =>
  name !== undefined && testQualityPolicy.hangGuardName.test(name);

/** The name an expression carries: `deadlineMs` or `limits.deadlineMs`. @param {ts.Node | undefined} node */
const expressionName = (node) => {
  if (node !== undefined && ts.isIdentifier(node)) return node.text;
  return node !== undefined && ts.isPropertyAccessExpression(node)
    ? node.name.text
    : undefined;
};

/** The binding that holds a timer handle: `const x = setTimeout(...)` or `x = setTimeout(...)`. @param {ts.Node} node */
const handleName = (node) => {
  const { parent } = node;
  if (ts.isVariableDeclaration(parent)) return expressionName(parent.name);
  return ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ? expressionName(parent.left)
    : undefined;
};

/** The executor function of a `new Promise(...)`. @param {ts.Node} node */
const isPromiseExecutor = (node) =>
  ts.isFunctionLike(node) &&
  ts.isNewExpression(node.parent) &&
  isIdentifierNamed(node.parent.expression, "Promise");

/**
 * The function a timer belongs to: the nearest one around it, looking
 * through a `new Promise` executor.
 * @param {ts.Node | undefined} node @returns {ts.Node | undefined}
 */
const owningFunction = (node) => {
  if (node === undefined || ts.isSourceFile(node)) return;
  return ts.isFunctionLike(node) && !isPromiseExecutor(node)
    ? node
    : owningFunction(node.parent);
};

/**
 * A callback that settles a promise and does nothing else: passed by name, as in
 * `setTimeout(resolve, 10)`, or a function that calls one name without
 * arguments, as in `() => resolve()`.
 * @param {ts.Expression} callback
 */
const onlySettles = (callback) => {
  if (ts.isIdentifier(callback)) return true;
  if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback))
    return false;
  const { body } = callback;
  const statements = ts.isBlock(body) ? body.statements : [];
  const [statement] = statements;
  const single =
    statements.length === 1 &&
    statement !== undefined &&
    ts.isExpressionStatement(statement)
      ? statement.expression
      : undefined;
  const expression = ts.isBlock(body) ? single : body;
  return (
    expression !== undefined &&
    ts.isCallExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.arguments.length === 0
  );
};

/**
 * A named hang guard. A handle or delay named for a guard decides.
 * Otherwise a callback that settles a promise and nothing else marks a sleep,
 * and a guard needs an owning function whose name says so.
 * @param {ts.CallExpression} node
 */
const isHangGuard = (node) => {
  const [callback, delay] = node.arguments;
  if (isGuardName(handleName(node)) || isGuardName(expressionName(delay)))
    return true;
  if (callback === undefined || onlySettles(callback)) return false;
  const owner = owningFunction(node.parent);
  return owner !== undefined && isGuardName(functionName(owner));
};

/** @param {ts.SourceFile} tree */
const importsEffect = (tree) =>
  [...importBindings(tree).values()].some(
    ({ module }) =>
      module === "effect" ||
      module.startsWith("effect/") ||
      module.startsWith("@effect/"),
  );

/** `import ... from "node:timers/promises"` or its dynamic `import()`. @param {ts.Node} node @returns {ts.StringLiteral | undefined} */
const sleepModuleLoad = (node) => {
  const isDynamicImport =
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword;
  /** @type {ts.Node | undefined} */
  let specifier;
  if (ts.isImportDeclaration(node)) specifier = node.moduleSpecifier;
  else if (isDynamicImport) specifier = node.arguments[0];
  return specifier !== undefined &&
    ts.isStringLiteral(specifier) &&
    sleepModules.has(specifier.text)
    ? specifier
    : undefined;
};

/** @param {ts.CallExpression} node @param {Context} context */
const isFakeTimers = (node, { effect }) =>
  effect &&
  ts.isPropertyAccessExpression(node.expression) &&
  isIdentifierNamed(node.expression.expression, "vi") &&
  node.expression.name.text === "useFakeTimers";

/**
 * @param {ts.SourceFile} tree @param {ts.Node} node @param {Context} context
 * @returns {ReadonlyArray<Report>}
 */
const inspectNode = (tree, node, context) => {
  const sleepModule = sleepModuleLoad(node);
  if (sleepModule !== undefined)
    return [
      reportAt(tree, sleepModule, {
        data: { module: sleepModule.text },
        messageId: "timerPromises",
      }),
    ];
  if (!ts.isCallExpression(node)) return [];
  if (isFakeTimers(node, context)) return [reportAt(tree, node, "fakeTimers")];
  const name = timerName(node, context);
  return name === undefined || isHangGuard(node)
    ? []
    : [reportAt(tree, node, { data: { name }, messageId: "sleep" })];
};

/** @param {SyntaxInput} input */
const inspect = ({ tree }) => {
  /** @type {Context} */
  const context = {
    effect: importsEffect(tree),
    imports: importBindings(tree),
    scopes: bindingScopes(tree),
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
    sleep: `Do not sequence a test with {{name}}: wait on the event itself (Deferred, Latch, a stream line, child IPC) or advance TestClock; a timer that only bounds a hang belongs in a helper, handle or delay named for it, such as withDeadline (${testLink("time")}).`,
    timerPromises: `Do not sleep through {{module}}: wait on the event itself (Deferred, Latch, a stream line, child IPC) or advance TestClock (${testLink("time")}).`,
  },
  name: "test-sleep",
});
