import { createHash } from "node:crypto";

import type { TurnSendParameters } from "@maiaos/protocol";

const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

/** Files count toward the digest when a send carries some, so a send without any keeps the digest it always had. */
export const turnSendRequestDigest = (parameters: TurnSendParameters): string =>
  sha256(
    JSON.stringify([
      "turn.send",
      parameters.commandId,
      parameters.expectedRevision,
      parameters.input.type,
      parameters.input.text,
      parameters.sessionId,
      ...(parameters.attachments === undefined
        ? []
        : [
            parameters.attachments.map(({ data, mediaType, name }) => [
              name,
              mediaType,
              sha256(data),
            ]),
          ]),
    ]),
  );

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
