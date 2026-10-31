import ts from "typescript";

import { applicationRule } from "../application-rule/index.mjs";
import { effectLink } from "../policy/index.mjs";
import { nodesOf, reportAt } from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax-rule.mjs").Report} Report
 */

/** A SQL string that begins a transaction: BEGIN, BEGIN IMMEDIATE, and the rest. */
const beginsTransaction = /^\s*BEGIN\b/iu;

/** @param {ts.Node} node */
const isBeginText = (node) =>
  (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
  beginsTransaction.test(node.text);

/** `receiver.exec(...)`. @param {ts.Node} node @returns {node is ts.CallExpression} */
const isExecCall = (node) =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === "exec";

/** @param {SyntaxInput} input @returns {ReadonlyArray<Report>} */
const inspect = ({ tree }) =>
  nodesOf(tree)
    .filter(isExecCall)
    .flatMap(({ arguments: [sql] }) =>
      sql === undefined ? [] : [sql, ...nodesOf(sql)].filter(isBeginText),
    )
    .map((literal) => reportAt(tree, literal, "immediateTransaction"));

export const immediateTransaction = applicationRule({
  description:
    "A write transaction begins in one helper, never in a hand-written BEGIN. The rule reads syntax: it sees a string or template literal that starts with BEGIN in the SQL argument of an `exec(...)` call, including one chosen by a conditional. It misses SQL built from parts, text passed through a variable, and `prepare(...)`.",
  inspect,
  messages: {
    immediateTransaction: `Use inImmediateTransaction from storage/transaction; a hand-written BEGIN repeats the commit and rollback handling (${effectLink("transactions")}).`,
  },
  name: "immediate-transaction",
});
