import ts from "typescript";

import { fileKey } from "../../source-organization/index.mjs";
import { effectLink } from "../policy/index.mjs";
import {
  isApplicationSource,
  nodesOf,
  reportAt,
  syntaxRule,
} from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax-rule.mjs").Report} Report
 */

/** The ids of the executors the Node runs (H1a). */
const executorIds = new Set(["claude-code", "codex-cli", "maia-agent", "pi"]);

/**
 * Where an executor id may appear: each adapter under
 * `services/node/src/harness/`, the executor registry, the protocol file
 * that defines the ids, and the agent package's own reader of the managed Pi
 * runtime it runs on (`.maia/maia.json` `agent.runtime`). Add an adapter's folder here when it lands.
 */
const executorHome =
  /^(?:services\/node\/src\/harness\/(?:claude|codex|pi-executor|pi-managed|pi-rpc|registry)\/|packages\/protocol\/src\/executor\/policy\.ts$|packages\/agent\/src\/resources\/resources\.ts$)/u;

/** @param {ts.Node} node */
const isExecutorLiteral = (node) =>
  (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
  executorIds.has(node.text);

/** @param {SyntaxInput} input @returns {ReadonlyArray<Report>} */
const inspect = ({ tree }) =>
  nodesOf(tree)
    .filter(isExecutorLiteral)
    .map((literal) =>
      reportAt(tree, literal, {
        data: { value: /** @type {ts.StringLiteral} */ (literal).text },
        messageId: "harnessLiteral",
      }),
    );

export const harnessLiteral = syntaxRule({
  applies: (source) =>
    isApplicationSource(source) && !executorHome.test(fileKey(source)),
  description:
    "The executor registry names every executor. The rule reads syntax: it sees a string or template literal, in a value or a type, whose text is exactly `claude-code`, `codex-cli`, `maia-agent` or `pi`. It misses an id built from parts or held in a variable. The adapter folders, the registry, the protocol file that defines the ids, tests and test support are out of scope.",
  inspect,
  messages: {
    harnessLiteral: `Use the executor registry (services/node/src/harness/registry) instead of the literal "{{value}}"; adapters keep their literals inside harness/<name>/ (${effectLink("harness")}).`,
  },
  name: "harness-literal",
});
