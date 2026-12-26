import { createHash } from "node:crypto";

import type {
  TurnQueueEditParameters,
  TurnQueuePromoteParameters,
  TurnSendParameters,
} from "@maiaos/protocol";

const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

/**
 * Files count toward the digest when a send carries some, and so does the
 * delivery mode `now`, so a queued send without files keeps the digest it
 * always had.
 */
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
      ...(parameters.delivery === "now" ? ["now"] : []),
    ]),
  );

export const turnQueueEditRequestDigest = (
  parameters: TurnQueueEditParameters,
): string =>
  sha256(
    JSON.stringify([
      "turn.queue.edit",
      parameters.commandId,
      parameters.expectedRevision,
      parameters.input.type,
      parameters.input.text,
      parameters.turnId,
    ]),
  );

export const turnQueuePromoteRequestDigest = (
  parameters: TurnQueuePromoteParameters,
): string =>
  sha256(
    JSON.stringify([
      "turn.queue.promote",
      parameters.commandId,
      parameters.expectedRevision,
      parameters.turnId,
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

/** The digest a promote's handed-over text carries: the promoted turn's, whatever path delivers it. */
export const turnPromoteDeliveryDigest = (turnId: string): string =>
  sha256(JSON.stringify(["turn.queue.promote.now", turnId]));
