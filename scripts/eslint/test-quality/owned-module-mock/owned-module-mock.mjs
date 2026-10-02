import ts from "typescript";

import {
  isIdentifierNamed,
  isOwnedModule,
  isTestSource,
  nodesOf,
  reportAt,
  syntaxRule,
} from "../../effect-boundaries/index.mjs";
import { testLink } from "../policy/index.mjs";

/**
 * @typedef {import("../../effect-boundaries/syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../../effect-boundaries/syntax/syntax-rule.mjs").Report} Report
 */

const vitestMocks = new Set(["doMock", "mock"]);

/** `vi.mock`, `vi.doMock`, or node:test `mock.module` (also `t.mock.module`). @param {ts.Expression} callee */
const isModuleMock = (callee) => {
  if (!ts.isPropertyAccessExpression(callee)) return false;
  if (isIdentifierNamed(callee.expression, "vi"))
    return vitestMocks.has(callee.name.text);
  return (
    callee.name.text === "module" &&
    (isIdentifierNamed(callee.expression, "mock") ||
      (ts.isPropertyAccessExpression(callee.expression) &&
        callee.expression.name.text === "mock"))
  );
};

/**
 * The mocked specifier: a string, or `import("./x")` in Vitest's typed form.
 * @param {ts.Expression | undefined} argument @returns {ts.StringLiteralLike | undefined}
 */
const mockedSpecifier = (argument) => {
  if (argument === undefined || ts.isStringLiteralLike(argument))
    return argument;
  const specifier =
    ts.isCallExpression(argument) &&
    argument.expression.kind === ts.SyntaxKind.ImportKeyword
      ? argument.arguments[0]
      : undefined;
  return specifier !== undefined && ts.isStringLiteralLike(specifier)
    ? specifier
    : undefined;
};

/** @param {ts.SourceFile} tree @param {ts.Node} node @returns {ReadonlyArray<Report>} */
const inspectNode = (tree, node) => {
  if (!ts.isCallExpression(node) || !isModuleMock(node.expression)) return [];
  const specifier = mockedSpecifier(node.arguments[0]);
  return specifier !== undefined && isOwnedModule(specifier.text)
    ? [
        reportAt(tree, node, {
          data: { specifier: specifier.text },
          messageId: "ownedModule",
        }),
      ]
    : [];
};

/** @param {SyntaxInput} input */
const inspect = ({ tree }) =>
  nodesOf(tree).flatMap((node) => inspectNode(tree, node));

export const ownedModuleMock = syntaxRule({
  applies: isTestSource,
  description:
    "Tests exercise owned modules for real; module mocks are only for third-party code behind an owned adapter.",
  inspect,
  messages: {
    ownedModule: `Do not replace the owned module {{specifier}}: run the real code and inject its narrow typed port, an Effect test Layer, real SQLite or a real loopback boundary instead (${testLink("doubles")}).`,
  },
  name: "owned-module-mock",
});
