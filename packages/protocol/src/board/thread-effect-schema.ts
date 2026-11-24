import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";

import {
  BOARD_SCHEMA_VERSION,
  boardActorEffectSchema,
  boardMessageEffectSchema,
  boardPathEffectSchema,
  boardTaskStateEffectSchema,
  boardTextEffectSchema,
  boardThreadEffectSchema,
} from "./model-effect-schema.js";
import {
  asField,
  boardTaskCreateParametersEffectSchema,
  boardTaskSummaryEffectSchema,
  labelsEffectSchema,
  MAX_BOARD_TASK_TITLE_LENGTH,
  MAX_BOARD_THREAD_MESSAGES,
  messagePageFields,
  replyCountEffectSchema,
  request,
} from "./task-effect-schema.js";

export const MAX_BOARD_THREAD_PAGE_SIZE = 100;
/** Receipts of message changes name this target type and the thread's id. */
export const BOARD_THREAD_AGGREGATE_TYPE = "board_thread";

/**
 * A thread as a list reads it: the root message's first line (cut like a
 * task's title), the state when the thread is a task, the replies after the
 * root and the time of the newest message.
 */
export const boardThreadSummaryEffectSchema = Schema.Struct({
  author: Schema.optional(boardActorEffectSchema),
  createdAt: recordedAtEffectSchema,
  excerpt: Schema.String.check(
    Schema.isBetweenLength(1, MAX_BOARD_TASK_TITLE_LENGTH),
  ),
  id,
  lastActivityAt: recordedAtEffectSchema,
  path: boardPathEffectSchema,
  replyCount: replyCountEffectSchema,
  schemaVersion: Schema.Literal(BOARD_SCHEMA_VERSION),
  state: Schema.optional(boardTaskStateEffectSchema),
  workspaceId: id,
});

/** Starts a thread, which is not a task, under a path of the Workspace's board. */
export const boardMessagePostParametersEffectSchema =
  boardTaskCreateParametersEffectSchema;

/** Adds a message to a thread, a task's thread included. */
export const boardMessageReplyParametersEffectSchema = Schema.Struct({
  ...asField,
  commandId: id,
  labels: Schema.optional(labelsEffectSchema),
  text: boardTextEffectSchema,
  threadId: id,
});

/**
 * The threads at a path and every path below it, on whole segments, newest
 * activity first. `as` names the agent the read is for; the result echoes the
 * actor, and the name never adds access.
 */
export const boardPathReadParametersEffectSchema = Schema.Struct({
  ...asField,
  afterCursor: Schema.optional(id),
  limit: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: MAX_BOARD_THREAD_PAGE_SIZE, minimum: 1 }),
    ),
  ),
  path: boardPathEffectSchema,
  workspaceId: id,
});

export const boardThreadShowParametersEffectSchema = Schema.Struct({
  ...asField,
  ...messagePageFields,
  threadId: id,
});

const mutation = {
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  message: boardMessageEffectSchema,
  receipt: commandReceiptEffectSchema,
};

type MutationView = {
  readonly commandId: string;
  readonly message: { readonly id: string; readonly threadId: string };
  readonly method: string;
  readonly receipt: typeof commandReceiptEffectSchema.Type;
};
/** The receipt names the command and the thread the message joined. */
const receiptBinds = (value: MutationView): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === BOARD_THREAD_AGGREGATE_TYPE &&
  value.receipt.target.id === value.message.threadId;

export const boardMessagePostResultEffectSchema = Schema.Struct({
  ...mutation,
  method: Schema.Literal("board.message.post"),
  thread: boardThreadEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      receiptBinds(value) &&
      value.message.id === value.message.threadId &&
      value.thread.id === value.message.threadId,
    {
      expected: "a post result with the thread's root message and its receipt",
    },
  ),
);

export const boardMessageReplyResultEffectSchema = Schema.Struct({
  ...mutation,
  method: Schema.Literal("board.message.reply"),
}).check(
  Schema.makeFilter(
    (value) =>
      receiptBinds(value) && value.message.id !== value.message.threadId,
    {
      expected: "a reply result with a message after the root and its receipt",
    },
  ),
);

export const boardPathReadResultEffectSchema = Schema.Struct({
  /** Who read: the principal, or `<agent> via <principal>`. */
  actor: boardActorEffectSchema,
  items: Schema.Array(boardThreadSummaryEffectSchema).check(
    Schema.isMaxLength(MAX_BOARD_THREAD_PAGE_SIZE),
  ),
  method: Schema.Literal("board.path.read"),
  nextCursor: Schema.optional(id),
}).check(
  Schema.makeFilter(
    (value) =>
      new Set(value.items.map((thread) => thread.workspaceId)).size <= 1 &&
      (value.nextCursor === undefined || value.items.length > 0),
    { expected: "threads of one Workspace and a cursor only after items" },
  ),
);

/** `task` rides along when the thread is a task: its revision and its live claim. */
export const boardThreadShowResultEffectSchema = Schema.Struct({
  /** Who read: the principal, or `<agent> via <principal>`. */
  actor: boardActorEffectSchema,
  messages: Schema.Array(boardMessageEffectSchema).check(
    Schema.isMaxLength(MAX_BOARD_THREAD_MESSAGES),
  ),
  method: Schema.Literal("board.thread.show"),
  nextCursor: Schema.optional(id),
  task: Schema.optional(boardTaskSummaryEffectSchema),
  thread: boardThreadSummaryEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.messages.every((message) => message.threadId === value.thread.id) &&
      (value.nextCursor === undefined || value.messages.length > 0) &&
      (value.task === undefined
        ? value.thread.state === undefined
        : value.task.id === value.thread.id &&
          value.task.state === value.thread.state),
    {
      expected:
        "the thread's own messages, and its task exactly when it has a state",
    },
  ),
);

export const boardThreadRequestEffectSchema = Schema.Union([
  request("board.message.post", boardMessagePostParametersEffectSchema),
  request("board.message.reply", boardMessageReplyParametersEffectSchema),
  request("board.path.read", boardPathReadParametersEffectSchema),
  request("board.thread.show", boardThreadShowParametersEffectSchema),
]);

export const boardThreadResultEffectSchema = Schema.Union([
  boardMessagePostResultEffectSchema,
  boardMessageReplyResultEffectSchema,
  boardPathReadResultEffectSchema,
  boardThreadShowResultEffectSchema,
]);
