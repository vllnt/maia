import ts from "typescript";

import { applicationRule } from "../application-rule/index.mjs";
import { effectLink } from "../policy/index.mjs";
import { isIdentifierNamed, nodesOf, reportAt } from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax-rule.mjs").Report} Report
 */

/** Promise static method -> message id. */
const promiseStatics = new Map([
  ["all", "combinator"],
  ["allSettled", "combinator"],
  ["any", "combinator"],
  ["race", "combinator"],
  ["try", "promiseFactory"],
  ["withResolvers", "promiseFactory"],
]);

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
  const messageId =
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    isIdentifierNamed(node.expression.expression, "Promise")
      ? promiseStatics.get(node.expression.name.text)
      : undefined;
  if (messageId !== undefined && ts.isCallExpression(node))
    return [
      reportAt(tree, node.expression, {
        data: { method: node.expression.getText(tree) },
        messageId,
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
    combinator: `Replace {{method}} with Effect.all, Effect.race or Effect.raceAll, which interrupt the losers and keep typed errors (${effectLink("promises")}).`,
    newPromise: `Replace new Promise with Effect.callback, or lift the API once with Effect.tryPromise in a boundary adapter (${effectLink("promises")}).`,
    promiseFactory: `Replace {{method}} with a Deferred (Deferred.make, Deferred.await) or Effect.try, so completion and failure stay in the Effect runtime (${effectLink("promises")}).`,
  },
  name: "promise-orchestration",
});
