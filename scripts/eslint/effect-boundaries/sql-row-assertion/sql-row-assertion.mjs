import ts from "typescript";

import { applicationRule } from "../application-rule/index.mjs";
import { effectLink } from "../policy/index.mjs";
import { declarations, nodesOf, reportAt } from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax-rule.mjs").Report} Report
 */

const readMethods = new Set(["all", "get", "iterate"]);

/** A type assertion: `value as T` or `<T>value`. @param {ts.Node} node */
const isAssertion = (node) =>
  ts.isAsExpression(node) || ts.isTypeAssertionExpression(node);

/** The expression under parentheses, non-null assertions and nested assertions. @param {ts.Expression} node @returns {ts.Expression} */
const unwrap = (node) =>
  ts.isParenthesizedExpression(node) ||
  ts.isNonNullExpression(node) ||
  isAssertion(node)
    ? unwrap(node.expression)
    : node;

/** `receiver.prepare(...)`. @param {ts.Expression} node */
const isPrepareCall = (node) =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === "prepare";

/** @typedef {Readonly<{ declaration: ts.Node; scope: ts.Node }>} Binding */

/**
 * Every declaration in the file, grouped by the name it binds, through the
 * shared scope reader (variables, parameters, functions, classes, catch).
 * @param {ts.SourceFile} tree @returns {ReadonlyMap<string, ReadonlyArray<Binding>>}
 */
const bindingsByName = (tree) => {
  /** @type {Map<string, Array<Binding>>} */
  const byName = new Map();
  nodesOf(tree).forEach((declaration) => {
    declarations(declaration).forEach(([name, scope]) => {
      if (scope !== undefined)
        byName.set(name, [...(byName.get(name) ?? []), { declaration, scope }]);
    });
  });
  return byName;
};

/** @param {Binding} binding */
const isPreparedConst = ({ declaration }) =>
  ts.isVariableDeclaration(declaration) &&
  ts.isIdentifier(declaration.name) &&
  ts.isVariableDeclarationList(declaration.parent) &&
  (declaration.parent.flags & ts.NodeFlags.Const) !== 0 &&
  declaration.initializer !== undefined &&
  isPrepareCall(unwrap(declaration.initializer));

/**
 * Whether the name at `use` resolves, through the nearest scope that declares
 * it, to a single `const` bound to a prepared statement.
 * @param {ts.Identifier} use @param {ReadonlyMap<string, ReadonlyArray<Binding>>} byName
 * @returns {boolean}
 */
const isPreparedStatement = (use, byName) => {
  const candidates = byName.get(use.text) ?? [];
  /** @param {ts.Node | undefined} scope @returns {boolean} */
  const resolve = (scope) => {
    if (scope === undefined) return false;
    const here = candidates.filter((binding) => binding.scope === scope);
    if (here.length === 0) return resolve(scope.parent);
    const [only] = here;
    return here.length === 1 && only !== undefined && isPreparedConst(only);
  };
  return resolve(use.parent);
};

/**
 * `.prepare(...).get/all/iterate(...)`, or the same on a name bound to a
 * prepared statement.
 * @param {ts.Expression} node @param {ReadonlyMap<string, ReadonlyArray<Binding>>} byName
 */
const readsRows = (node, byName) => {
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    !readMethods.has(node.expression.name.text)
  )
    return false;
  const receiver = unwrap(node.expression.expression);
  return (
    isPrepareCall(receiver) ||
    (ts.isIdentifier(receiver) && isPreparedStatement(receiver, byName))
  );
};

/** Whether a parent assertion already covers this one, so a chain reports once. @param {ts.Node} node @returns {boolean} */
const insideAssertion = (node) => {
  const { parent } = node;
  return (
    parent !== undefined &&
    (isAssertion(parent) ||
      (ts.isParenthesizedExpression(parent) && insideAssertion(parent)))
  );
};

/** @param {SyntaxInput} input @returns {ReadonlyArray<Report>} */
const inspect = ({ tree }) => {
  const byName = bindingsByName(tree);
  return nodesOf(tree)
    .filter(
      (node) =>
        isAssertion(node) &&
        !insideAssertion(node) &&
        readsRows(unwrap(/** @type {ts.AsExpression} */ (node)), byName),
    )
    .map((node) => reportAt(tree, node, "sqlRowAssertion"));
};

export const sqlRowAssertion = applicationRule({
  description:
    "A SQLite row is decoded with an Effect Schema where it is read, never asserted to a type. The rule reads syntax: it sees `.prepare(...).get/all/iterate(...)` and the same call on a `const` bound once to a prepared statement, under `as`, `as unknown as`, `<T>` or a non-null assertion. A name is resolved through the nearest scope that declares it, so a `Map` parameter named `statement` elsewhere is not a statement. It misses a cast of a variable that already holds the row, a statement passed in as a parameter or held in a property, computed member access, and rows read through a helper.",
  inspect,
  messages: {
    sqlRowAssertion: `Decode this row with an Effect Schema (Schema.decodeUnknownOption at the reader, raising a storage_corrupt runtime error from the failure branch); do not assert its type (${effectLink("sqlRows")}).`,
  },
  name: "sql-row-assertion",
});
