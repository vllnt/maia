import { createHash } from "node:crypto";

import type {
  VoicePiRelayParameters,
  VoicePiRelayPreviewParameters,
} from "@maiaos/protocol";

const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export const voicePiRelayBodyIntentDigest = (body: string): string =>
  createHash("sha256").update(body).digest("hex");

export const voicePiRelayPreviewIntentDigest = (
  actorId: string,
  parameters: VoicePiRelayPreviewParameters,
  sessionId: string,
  expiresAt: string,
): string =>
  digest([
    "voice.pi.relay",
    actorId,
    voicePiRelayBodyIntentDigest(parameters.body),
    parameters.commandId,
    parameters.workspaceId,
    parameters.expectedWorkspaceRevision,
    parameters.expectedContextRevision,
    sessionId,
    expiresAt,
  ]);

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
