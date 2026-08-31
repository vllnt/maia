import type { ProtocolError } from "@maiaos/sdk";

import type { CommandContext } from "../command-line/context.js";
import { reportError, writeStatusResult } from "../command-line/output.js";

const createUnavailableError = (): ProtocolError => ({
  code: "node_unavailable",
  message: "The local Maia node is unavailable.",
  retryable: true,
});

export const runStatusCommand = async (
  context: CommandContext,
): Promise<number> => {
  try {
    const node = await context.dependencies.readStatus();
    writeStatusResult(node, context);
    return 0;
  } catch {
    return reportError(createUnavailableError(), context);
  }
};
