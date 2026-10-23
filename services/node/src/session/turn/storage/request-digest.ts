import { createHash } from "node:crypto";

import type { TurnSendParameters } from "@maiaos/protocol";

export const turnSendRequestDigest = (parameters: TurnSendParameters): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "turn.send",
        parameters.commandId,
        parameters.expectedRevision,
        parameters.input.type,
        parameters.input.text,
        parameters.sessionId,
      ]),
    )
    .digest("hex");

export const turnCancelRequestDigest = (parameters: {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly turnId: string;
}): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "turn.cancel",
        parameters.commandId,
        parameters.expectedRevision,
        parameters.turnId,
      ]),
    )
    .digest("hex");

export const turnInterruptRequestDigest = (parameters: {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly turnId: string;
}): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "turn.interrupt",
        parameters.commandId,
        parameters.expectedRevision,
        parameters.turnId,
      ]),
    )
    .digest("hex");
