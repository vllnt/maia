import type { LocalNodeCallResult } from "@maiaos/sdk";

import { writeNode } from "../connection";

/** The Node's preview of a steer: the path it takes and what a confirmation repeats. */
export type SteerPreview = LocalNodeCallResult<"turn.steer.preview">;

/** A file as `turn.send` carries it: its name, media type and bytes in base64. */
export type MessageFile = {
  readonly data: string;
  readonly mediaType: string;
  readonly name: string;
};

/** What a person gives to send: the words, the Session and the revision the page read. */
export type Message = {
  /** Files for the turn; absent or empty sends none. */
  readonly attachments?: readonly MessageFile[];
  /** `now` reaches the running turn at once (D-437); absent queues behind it. */
  readonly delivery?: "now";
  readonly revision: string;
  readonly sessionId: string;
  readonly text: string;
};

/**
 * Queues a message behind the Session's running turn, or starts a turn when
 * none runs: `turn.send`. A retry passes the first attempt's command id as `reuse`, so
 * the Node answers both as one command.
 */
export const queueMessage = (
  { attachments = [], delivery, revision, sessionId, text }: Message,
  reuse?: string,
) =>
  writeNode(
    (client, { commandId, options }) =>
      client.sendTurn(
        {
          ...(attachments.length === 0
            ? {}
            : {
                attachments: attachments.map(({ data, mediaType, name }) => ({
                  data,
                  mediaType,
                  name,
                })),
              }),
          commandId,
          ...(delivery === undefined ? {} : { delivery }),
          expectedRevision: revision,
          input: { text, type: "text" },
          sessionId,
        },
        options,
      ),
    reuse,
  );

/** What a steer names beyond the words: the running turn. */
export type Steer = Pick<Message, "revision" | "text"> & {
  readonly turnId: string;
};

/**
 * Asks the Node what steering the running turn would do: `turn.steer.preview`.
 * Nothing changes yet. The confirmation repeats the preview's command id, so a
 * retry that passes the first command id as `reuse` confirms the same command.
 */
export const previewSteer = (
  { revision, text, turnId }: Steer,
  reuse?: string,
) =>
  writeNode(
    (client, { commandId, options }) =>
      client.call(
        "turn.steer.preview",
        {
          commandId,
          expectedRevision: revision,
          input: { text, type: "text" },
          turnId,
        },
        options,
      ),
    reuse,
  );

/**
 * Confirms a previewed steer: `turn.steer.confirm` repeats what the preview
 * bound, under the preview's own command ID.
 */
export const confirmSteer = (preview: SteerPreview) =>
  writeNode(
    (client, { commandId, options }) =>
      client.call(
        "turn.steer.confirm",
        {
          commandId,
          expectedRevision: preview.expectedRevision,
          input: preview.input,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
          turnId: preview.turnId,
          validUntil: preview.validUntil,
        },
        options,
      ),
    preview.commandId,
  );

/** What a steer's path means for the running turn, in the words shown before the person confirms. */
export const STEER_PATH_WARNING: Readonly<
  Record<SteerPreview["path"], string>
> = {
  ["interrupt-restart"]:
    "This harness cannot take input mid-turn. Confirming interrupts the running turn and discards its in-flight work. Your message then runs as the next turn.",
  native: "Confirming delivers your message into the running turn.",
};
