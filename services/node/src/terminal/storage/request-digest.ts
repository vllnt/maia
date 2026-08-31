import { createHash } from "node:crypto";

import type { TerminalCreateParameters } from "@maiaos/protocol";

export const terminalCreateRequestDigest = (
  parameters: TerminalCreateParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "terminal.create",
        parameters.commandId,
        parameters.expectedRevision,
        parameters.workspaceId,
      ]),
    )
    .digest("hex");
