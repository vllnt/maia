import { createHash } from "node:crypto";

import type { VoicePiRelayParameters } from "@maiaos/protocol";

export const voicePiRelayRequestDigest = (
  parameters: VoicePiRelayParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "voice.pi.relay",
        parameters.body,
        parameters.commandId,
        parameters.expectedContextRevision,
        parameters.expectedWorkspaceRevision,
        parameters.sessionId,
        parameters.workspaceId,
      ]),
    )
    .digest("hex");
