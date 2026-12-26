import type { DatabaseSync } from "node:sqlite";

import type { TurnSendParameters } from "@maiaos/protocol";
import {
  MAX_TURN_QUEUE_PREVIEW_BYTES,
  type TurnQueueListResult,
  turnQueueListResultSchema,
} from "@maiaos/protocol";

import { readSession } from "../../../storage/record/index.js";
import { readDueUsageLimitRows } from "../../../usage-limit/index.js";
import {
  decodeTurnRow,
  readTurnAttachmentContent,
  statementWithBigInts,
  type TurnRow,
  turnSelect,
} from "../record/index.js";

const utf8 = new TextEncoder();

/** The input cut to the preview bound at a character boundary. */
const inputPreview = (text: string): string => {
  const bytes = utf8.encode(text);
  if (bytes.byteLength <= MAX_TURN_QUEUE_PREVIEW_BYTES) return text;
  return new TextDecoder()
    .decode(bytes.subarray(0, MAX_TURN_QUEUE_PREVIEW_BYTES))
    .replace(/�+$/u, "");
};

const queueEntry = (row: TurnRow, index: number) => ({
  createdAt: row.createdAt,
  id: row.id,
  inputPreview: inputPreview(row.inputText),
  position: index + 1,
  revision: row.revision.toString(),
});

const activeEntry = (row: TurnRow | undefined) =>
  row === undefined
    ? {}
    : {
        activeTurn: {
          id: row.id,
          revision: row.revision.toString(),
          state: row.state,
        },
      };

/** The dispatching or running turn and the queued turns behind it, in send order. */
export const readTurnQueue = (
  database: DatabaseSync,
  sessionId: string,
): TurnQueueListResult => {
  readSession(database, sessionId);
  const rows = statementWithBigInts(
    database,
    `${turnSelect} WHERE session_id = ?
     AND state IN ('queued', 'dispatching', 'running') ORDER BY sequence`,
  )
    .all(sessionId)
    .map(decodeTurnRow);
  return turnQueueListResultSchema.parse({
    ...activeEntry(rows.find((row) => row.state !== "queued")),
    method: "turn.queue.list",
    queue: rows.filter((row) => row.state === "queued").map(queueEntry),
    sessionId,
  });
};

export const readDueUsageLimitTurns = (database: DatabaseSync, now: string) =>
  readDueUsageLimitRows(database, now).map(
    ({ inputText, revision, sessionId, turnId }) => {
      const files = readTurnAttachmentContent(database, turnId);
      const parameters = {
        ...(files.length === 0
          ? {}
          : {
              attachments: files.map(({ content, mediaType, name }) => ({
                data: Buffer.from(content).toString("base64"),
                mediaType,
                name,
              })),
            }),
        commandId: `usage_retry.${turnId}`,
        expectedRevision: revision,
        input: { text: inputText, type: "text" },
        sessionId,
      } satisfies TurnSendParameters;
      return { parameters, turnId };
    },
  );
