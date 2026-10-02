import ts from "typescript";

import { applicationRule } from "../application-rule/index.mjs";
import { effectLink } from "../policy/index.mjs";
import { isIdentifierNamed, nodesOf, reportAt } from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax-rule.mjs").Report} Report
 */

const combinators = new Set(["all", "allSettled", "any", "race"]);

/** @param {ts.Node} node */
const asyncModifier = (node) =>
  ts.canHaveModifiers(node)
    ? ts
        .getModifiers(node)
        ?.find((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)
    : undefined;

/** @param {ts.SourceFile} tree @param {ts.Node} node @returns {ReadonlyArray<Report>} */
const inspectNode = (tree, node) => {
  if (ts.isNewExpression(node) && isIdentifierNamed(node.expression, "Promise"))
    return [reportAt(tree, node, "newPromise")];
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    isIdentifierNamed(node.expression.expression, "Promise") &&
    combinators.has(node.expression.name.text)
  )
    return [
      reportAt(tree, node.expression, {
        data: { method: node.expression.name.text },
        messageId: "combinator",
      }),
    ];
  if (ts.isFunctionLike(node)) {
    const modifier = asyncModifier(node);
    return modifier ? [reportAt(tree, modifier, "asyncFunction")] : [];
  }
  if (ts.isAwaitExpression(node)) return [reportAt(tree, node, "await")];
  return ts.isForOfStatement(node) && node.awaitModifier
    ? [reportAt(tree, node.awaitModifier, "await")]
    : [];
};

/** @param {SyntaxInput} input */
const inspect = ({ tree }) =>
  nodesOf(tree).flatMap((node) => inspectNode(tree, node));

export const promiseOrchestration = applicationRule({
  description:
    "Application code orchestrates with Effect, not with Promise constructors, combinators, async functions or await.",
  inspect,
  messages: {
    asyncFunction: `Write this async function as Effect.fn or Effect.gen and yield* its steps; only an allow-listed boundary adapter returns a Promise (${effectLink("promises")}).`,
    await: `Replace await with yield* inside Effect.gen or Effect.fn; lift a third-party Promise once with Effect.tryPromise at its adapter (${effectLink("promises")}).`,
    combinator: `Replace Promise.{{method}} with Effect.all, Effect.race or Effect.raceAll, which interrupt the losers and keep typed errors (${effectLink("promises")}).`,
    newPromise: `Replace new Promise with Effect.callback, or lift the API once with Effect.tryPromise in a boundary adapter (${effectLink("promises")}).`,
  },
  name: "promise-orchestration",
});
