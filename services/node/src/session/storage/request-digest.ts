import { createHash } from "node:crypto";

import type {
  SessionCreateParameters,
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
        parameters.runtime,
        parameters.workspaceId,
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
