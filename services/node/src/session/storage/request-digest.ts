import { createHash } from "node:crypto";

import type {
  SessionCreateParameters,
  SessionSpawnParameters,
  SessionStartParameters,
} from "@maiaos/protocol";

export const sessionCreateRequestDigest = (
  parameters: SessionCreateParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "session.create",
        parameters.commandId,
        parameters.expectedRevision,
        parameters.connectionId === undefined
          ? "pi"
          : ["executor", parameters.connectionId],
        parameters.workspaceId,
        ...(parameters.definitionRef === undefined
          ? []
          : [
              [
                parameters.definitionRef.key,
                parameters.definitionRef.version,
                parameters.definitionRef.contentDigest,
              ],
            ]),
      ]),
    )
    .digest("hex");

export const sessionSpawnRequestDigest = (
  parameters: SessionSpawnParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "session.spawn",
        parameters.commandId,
        parameters.expectedRevision,
        parameters.harness,
        parameters.parentSessionId,
        parameters.workspaceId,
        ...(parameters.definitionRef === undefined
          ? []
          : [
              [
                parameters.definitionRef.key,
                parameters.definitionRef.version,
                parameters.definitionRef.contentDigest,
              ],
            ]),
      ]),
    )
    .digest("hex");

export const sessionStartRequestDigest = (
  parameters: SessionStartParameters,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "session.start",
        parameters.commandId,
        parameters.expectedRevision,
        parameters.sessionId,
      ]),
    )
    .digest("hex");
