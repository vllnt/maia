import {
  BOARD_SCHEMA_VERSION,
  type BoardActor,
  type BoardMessage,
  boardMessageSchema,
  type BoardTaskActivity,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import { decodeJson } from "./decode.js";

const messageRowSchema = Schema.Struct({
  authorJson: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  id: Schema.String,
  labelsJson: Schema.String,
  linksJson: Schema.String,
  sequence: Schema.Number,
  text: Schema.String,
  threadId: Schema.String,
});

/** The columns a message row decodes from; `sequence` orders a thread and pages it. */
export const MESSAGE_COLUMNS = `sequence, message_id AS id, thread_id AS threadId,
  author AS authorJson, body AS text, labels AS labelsJson, links AS linksJson,
  created_at AS createdAt`;

/** A stored message and its place in the board's message order. */
export const decodeMessageRow = (
  row: unknown,
): { readonly message: BoardMessage; readonly sequence: number } => {
  const stored = Schema.decodeUnknownSync(messageRowSchema)(row);
  return {
    message: boardMessageSchema.parse({
      ...(stored.authorJson === null
        ? {}
        : { author: decodeJson(stored.authorJson) }),
      createdAt: stored.createdAt,
      id: stored.id,
      labels: decodeJson(stored.labelsJson),
      links: decodeJson(stored.linksJson),
      schemaVersion: BOARD_SCHEMA_VERSION,
      text: stored.text,
      threadId: stored.threadId,
    }),
    sequence: stored.sequence,
  };
};

/** A cursor is the sequence of the last row of a page, kept as text; the Node refuses any other text. */
export const cursorSequence = (afterCursor: string | undefined): number => {
  if (afterCursor === undefined) return 0;
  if (!/^(?:0|[1-9]\d{0,15})$/u.test(afterCursor))
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The board cursor is not one this Node issued.",
    );
  return Number(afterCursor);
};

/** The cursor of the last row on the page, when more rows follow it; `rows` holds one row more than the page. */
export const cursorFields = <TRow>(
  rows: readonly TRow[],
  limit: number,
  sequenceOf: (row: TRow) => number,
): { readonly nextCursor?: string } => {
  const last = rows.slice(0, limit).at(-1);
  return rows.length > limit && last !== undefined
    ? { nextCursor: String(sequenceOf(last)) }
    : {};
};

/** One entry of a task's activity, never changed once written; every task change writes one through here. */
export type ActivityEntry = {
  readonly actor: BoardActor;
  readonly at: string;
  readonly commandId: string;
  readonly fields?: readonly string[];
  readonly kind: BoardTaskActivity["kind"];
  readonly origin: "maia" | "node";
  readonly revision: number | string;
  readonly taskId: string;
};

export const activityRowSchema = Schema.Struct({
  actorJson: Schema.String,
  at: Schema.String,
  fieldsJson: Schema.NullOr(Schema.String),
  kind: Schema.String,
  origin: Schema.String,
  revision: Schema.Number,
});

/** A thread's replies, counted for the thread row `th`: its messages after the root. */
export const REPLY_COUNT = `(SELECT count(*) - 1 FROM board_messages r
  WHERE r.thread_id = th.thread_id)`;
