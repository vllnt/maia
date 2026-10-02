import ts from "typescript";

import { applicationRule } from "../application-rule/index.mjs";
import { effectLink } from "../policy/index.mjs";
import { reportAt } from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 */

/** Block-scope flags of a `var` list (none) and of a `let` list. @type {ReadonlySet<number>} */
const mutableScopes = new Set([0, ts.NodeFlags.Let]);

/** A `let` or `var` list; `const`, `using` and ambient declarations hold no module state. @param {ts.VariableStatement} statement */
const isMutable = (statement) =>
  mutableScopes.has(
    statement.declarationList.flags & ts.NodeFlags.BlockScoped,
  ) &&
  !ts
    .getModifiers(statement)
    ?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword);

/** @param {SyntaxInput} input */
const inspect = ({ tree }) =>
  tree.statements
    .filter(ts.isVariableStatement)
    .filter(isMutable)
    .flatMap((statement) =>
      statement.declarationList.declarations.map((declaration) =>
        reportAt(tree, declaration.name, {
          data: { name: declaration.name.getText(tree) },
          messageId: "moduleLet",
        }),
      ),
    );

export const moduleState = applicationRule({
  description:
    "Application modules hold no mutable top-level bindings; state lives in a Ref owned by a service.",
  inspect,
  messages: {
    moduleLet: `Move the mutable module binding {{name}} into a Ref (or SynchronizedRef) created by the service Layer that owns it, so each runtime and test gets its own state (${effectLink("moduleState")}).`,
  },
  name: "module-state",
});
