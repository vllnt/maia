import * as Effect from "effect/Effect";

import {
  CliRefusalError,
  type CommandContext,
  writeNodeResult,
} from "../../../command-line/index.js";
import type { CliNodeResult } from "../../../local-node/index.js";
import {
  type ApprovalCliResult,
  formatApprovalResult,
} from "../output/index.js";

export type ApprovalVerb = "answer" | "approve" | "deny";

export const missing = (name: string, client = "approval") =>
  Effect.die(new Error(`Missing ${client} client: ${name}.`));

export const write =
  (context: CommandContext) =>
  (result: CliNodeResult<ApprovalCliResult>): number =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: value.method, result: value }),
      toText: formatApprovalResult,
    });

/**
 * A person answers at a terminal that can prompt; a script, a pipe or an
 * agent's shell cannot. A Session credential may answer a question without a
 * terminal: the Node admits it for its children's questions alone (D-186).
 * `--as-coordinator` answers as the coordinator principal instead, without a
 * terminal, where the Project grants it (D-199).
 */
export const requirePerson = (
  context: CommandContext,
  verb: string,
  command = "session approval",
): void => {
  if (context.io.interactive !== true || context.io.prompt === undefined)
    throw new CliRefusalError({
      error: {
        code: "permission_denied",
        message: `Only a person can ${verb}: run 'maia ${command} ${verb}' at an interactive terminal, or answer from Desktop.`,
        retryable: false,
      },
    });
};
