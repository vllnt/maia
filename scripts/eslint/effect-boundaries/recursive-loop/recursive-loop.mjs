import ts from "typescript";

import { applicationRule } from "../application-rule/index.mjs";
import { effectLink } from "../policy/index.mjs";
import {
  bindingScopes,
  declarations,
  nodesOf,
  reportAt,
} from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax-rule.mjs").Report} Report
 * @typedef {import("../syntax/syntax.mjs").BindingScopes} BindingScopes
 */

/** `yield* operand`. @param {ts.Node} node @returns {node is ts.YieldExpression & { expression: ts.Expression }} */
const isDelegatingYield = (node) =>
  ts.isYieldExpression(node) &&
  node.asteriskToken !== undefined &&
  node.expression !== undefined;

/** `Effect.suspend(() => body)` or `Stream.suspend(() => body)`: the same value, one step later. @param {ts.CallExpression} call */
const suspended = (call) => {
  const [thunk] = call.arguments;
  return ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === "suspend" &&
    thunk !== undefined &&
    ts.isArrowFunction(thunk) &&
    !ts.isBlock(thunk.body)
    ? thunk.body
    : undefined;
};

/**
 * The call a `yield*` operand ends in: through parentheses, a trailing
 * `.pipe(...)` and `Effect.suspend(() => ...)`.
 * @param {ts.Expression} operand @returns {ts.CallExpression | undefined}
 */
const delegatedCall = (operand) => {
  if (ts.isParenthesizedExpression(operand))
    return delegatedCall(operand.expression);
  if (!ts.isCallExpression(operand)) return;
  const { expression } = operand;
  if (
    ts.isPropertyAccessExpression(expression) &&
    expression.name.text === "pipe"
  )
    return delegatedCall(expression.expression);
  const later = suspended(operand);
  return later === undefined ? operand : delegatedCall(later);
};

/** The value a function returns from this node: the operand of `return`, through `?:` branches and parentheses. @param {ts.Node} node @returns {boolean} */
const isReturned = (node) => {
  const { parent } = node;
  if (ts.isReturnStatement(parent)) return true;
  return (
    (ts.isParenthesizedExpression(parent) ||
      (ts.isConditionalExpression(parent) && parent.condition !== node)) &&
    isReturned(parent)
  );
};

/** The scope around `node` that binds `name`, innermost first. @param {ts.Node} node @param {string} name @param {BindingScopes} scopes @returns {ts.Node | undefined} */
const bindingScope = (node, name, scopes) => {
  const declaring = scopes.get(name);
  /** @param {ts.Node | undefined} current @returns {ts.Node | undefined} */
  const within = (current) =>
    current === undefined || declaring?.has(current) === true
      ? current
      : within(current.parent);
  return within(node.parent);
};

/**
 * Whether the function that `name` binds encloses `node`: a `const name = …`
 * or a `function name` around it, bound in the scope the call resolves to.
 * @param {ts.Node} node @param {string} name @param {BindingScopes} scopes
 */
const isInsideOwnFunction = (node, name, scopes) => {
  const scope = bindingScope(node, name, scopes);
  /** @param {ts.Node | undefined} current @returns {boolean} */
  const within = (current) =>
    current !== undefined &&
    (((ts.isVariableDeclaration(current) ||
      ts.isFunctionDeclaration(current) ||
      ts.isFunctionExpression(current)) &&
      declarations(current).some(
        ([declared, declaredScope]) =>
          declared === name && declaredScope === scope,
      )) ||
      within(current.parent));
  return scope !== undefined && within(node.parent);
};

/** `Stream.method(...)`. @param {ts.Node} node @param {string} method @returns {node is ts.CallExpression} */
const isStreamCall = (node, method) =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === method &&
  ts.isIdentifier(node.expression.expression) &&
  node.expression.expression.text === "Stream";

/** The name `Stream.suspend(() => name)` or `Stream.suspend(() => name(...))` starts again. @param {ts.Node} node */
const resubscribed = (node) => {
  const later = isStreamCall(node, "suspend") ? suspended(node) : undefined;
  const target =
    later !== undefined && ts.isCallExpression(later)
      ? later.expression
      : later;
  return target !== undefined && ts.isIdentifier(target) ? target : undefined;
};

/** @param {ts.SourceFile} tree @param {ts.Node} node @param {BindingScopes} scopes @returns {ReadonlyArray<Report>} */
const inspectYield = (tree, node, scopes) => {
  if (!isDelegatingYield(node) || !isReturned(node)) return [];
  const call = delegatedCall(node.expression);
  return call !== undefined &&
    ts.isIdentifier(call.expression) &&
    isInsideOwnFunction(node, call.expression.text, scopes)
    ? [
        reportAt(tree, node, {
          data: { name: call.expression.text },
          messageId: "selfLoop",
        }),
      ]
    : [];
};

/** @param {ts.SourceFile} tree @param {ts.Node} node @param {BindingScopes} scopes @returns {ReadonlyArray<Report>} */
const inspectConcat = (tree, node, scopes) =>
  isStreamCall(node, "concat")
    ? node.arguments.map(resubscribed).flatMap((name) =>
        name !== undefined && isInsideOwnFunction(name, name.text, scopes)
          ? [
              reportAt(tree, node, {
                data: { name: name.text },
                messageId: "selfStream",
              }),
            ]
          : [],
      )
    : [];

/** @param {SyntaxInput} input @returns {ReadonlyArray<Report>} */
const inspect = ({ tree }) => {
  const scopes = bindingScopes(tree);
  return nodesOf(tree).flatMap((node) => [
    ...inspectYield(tree, node, scopes),
    ...inspectConcat(tree, node, scopes),
  ]);
};

export const recursiveLoop = applicationRule({
  description:
    "A long-lived loop repeats in place instead of starting its own function again. The rule reads syntax: it sees `return yield* self(...)` (also through `?:`, a trailing `.pipe(...)` and `Effect.suspend(() => self(...))`) and `Stream.concat(Stream.suspend(() => self))` inside the function or constant that the name binds. It misses a loop through a second function, a method or a property, and a `yield*` that is not returned.",
  inspect,
  messages: {
    selfLoop: `{{name}} returns \`yield*\` of itself, so each pass nests one more generator and keeps it until the loop ends. Use Effect.repeat, Effect.whileLoop or Effect.forever to repeat in place (${effectLink("loops")}).`,
    selfStream: `{{name}} concats itself again, so each pass nests one more stream and keeps it. Use Stream.forever or Stream.repeat to repeat in place (${effectLink("loops")}).`,
  },
  name: "recursive-loop",
});
