import { createHash } from "node:crypto";

import type { VoicePiRelayParameters } from "@maiaos/protocol/voice-pi-relay";

const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export const voicePiRelayBodyIntentDigest = (body: string): string =>
  createHash("sha256").update(body).digest("hex");

export const voicePiRelayRequestDigest = (
  parameters: VoicePiRelayParameters,
): string =>
  digest([
    "voice.pi.relay",
    parameters.body,
    parameters.commandId,
    parameters.expectedContextRevision,
    parameters.expectedWorkspaceRevision,
    parameters.proof,
    parameters.sessionId,
    parameters.workspaceId,
  ]);
