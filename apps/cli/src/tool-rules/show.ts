import type { LocalNodeCallResult } from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  cell,
  type OutputContext,
  writeNodeResult,
} from "../command-line/emit/index.js";
import {
  CliArgumentError,
  parseOptions,
  requirePositionals,
} from "../command-line/input/index.js";
import type { CliNodeCall } from "../local-node/index.js";

/** What `project tool-rules show` needs of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type ShowContext = OutputContext & {
  readonly dependencies: { readonly call?: CliNodeCall };
};

type Shown = LocalNodeCallResult<"project.tool-rules.show">;

/** One rule per line: its number, action, kind and match, first match first. */
const showText = ({ rules, source }: Shown): string => {
  if (source === "none")
    return "No .maia/tool-rules.json: every request goes to a person.\n";
  if (rules.length === 0)
    return ".maia/tool-rules.json holds no rules: every request goes to a person.\n";
  return `${rules
    .map(
      (rule, index) =>
        `${String(index + 1)}\t${rule.action}\t${rule.kind}\t${cell(rule.kind === "command" ? rule.prefix : rule.path)}`,
    )
    .join("\n")}\n`;
};

/**
 * `maia project tool-rules show <project-id>`: the allow, ask and deny rules
 * a Project's agents run under, read from its versioned rules file.
 */
export const runProjectToolRulesShow = (
  tokens: readonly string[],
  context: ShowContext,
): Effect.Effect<number, never, SecureRandom.SecureRandom> => {
  const { positionals } = parseOptions(tokens, new Set());
  requirePositionals(positionals, 1);
  const [projectId = ""] = positionals;
  const { call } = context.dependencies;
  if (call === undefined)
    throw new CliArgumentError("Tool rules are unavailable.");
  return Effect.map(call("project.tool-rules.show", { projectId }), (result) =>
    writeNodeResult(result, context, {
      toResult: (value) => ({
        command: "project.tool-rules.show" as const,
        result: value,
      }),
      toText: ({ result: value }) => showText(value),
    }),
  );
};
