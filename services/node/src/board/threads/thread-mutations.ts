import {
  BOARD_SCHEMA_VERSION,
  BOARD_THREAD_AGGREGATE_TYPE,
  boardMessagePostResultSchema,
  boardMessageReplyResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import {
  boardActorOf,
  boardCommandIdentity,
  type BoardResult,
  type BoardThreadMutationRequest,
} from "../contract/index.js";
import {
  decodeMessageRow,
  MESSAGE_COLUMNS,
  requireWorkspace,
} from "../records/index.js";
import {
  type Context,
  ensureBoard,
  insertMessage,
  insertThread,
  requireWithinLimits,
  requireWorkspaceScope,
} from "../tasks/index.js";

type Request<TMethod extends BoardThreadMutationRequest["method"]> = Extract<
  BoardThreadMutationRequest,
  { readonly method: TMethod }
>;

const decodeStored = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ messageId: Schema.String })),
);

const messageOf = (context: Context, messageId: string) => {
  const row = context.database
    .prepare(
      `SELECT ${MESSAGE_COLUMNS} FROM board_messages WHERE message_id = ?`,
    )
    .get(messageId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "storage_failed",
      "The board message a receipt names is missing.",
    );
  return decodeMessageRow(row).message;
};

/** A thread as the model keeps it. The thread a post made is never a task. */
const threadOf = (context: Context, threadId: string) => {
  const row = context.database
    .prepare(
      `SELECT board_id AS boardId, created_at AS createdAt, thread_id AS id, path
       FROM board_threads WHERE thread_id = ?`,
    )
    .get(threadId);
  return {
    ...Schema.decodeUnknownSync(
      Schema.Struct({
        boardId: Schema.String,
        createdAt: Schema.String,
        id: Schema.String,
        path: Schema.String,
      }),
    )(row),
    schemaVersion: BOARD_SCHEMA_VERSION,
  };
};

/**
 * Rebuilds a recorded answer from the message the receipt names. The receipt
 * keeps the message's id alone, since the text and labels already live in
 * `board_messages`, and a receipt's result has a size cap well under a full
 * message.
 * `findPersistedCommand` has already refused a command id that another actor,
 * method or input used.
 */
const resultFromCommand = (
  context: Context,
  request: BoardThreadMutationRequest,
  persisted: PersistedCommandResult,
): BoardResult => {
  const { commandId } = request.parameters;
  const message = messageOf(
    context,
    decodeStored(persisted.resultJson).messageId,
  );
  const answer = {
    commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    message,
    method: request.method,
    receipt: commandReceiptFromPersisted(commandId, persisted),
  };
  return request.method === "board.message.post"
    ? boardMessagePostResultSchema.parse({
        ...answer,
        thread: threadOf(context, message.threadId),
      })
    : boardMessageReplyResultSchema.parse(answer);
};

type Entry = {
  readonly eventType: string;
  readonly messageId: string;
  readonly path: string;
  readonly threadId: string;
};

/** Records the change's receipt and event in the open transaction. */
const record = (
  context: Context,
  request: BoardThreadMutationRequest,
  entry: Entry,
): PersistedCommandResult =>
  commitCommandInCurrentTransaction(
    context.database,
    {
      ...boardCommandIdentity(context.caller, request),
      aggregateId: entry.threadId,
      aggregateType: BOARD_THREAD_AGGREGATE_TYPE,
      eventPayloadJson: JSON.stringify({
        messageId: entry.messageId,
        path: entry.path,
        threadId: entry.threadId,
      }),
      eventType: entry.eventType,
      resultJson: JSON.stringify({ messageId: entry.messageId }),
      targetId: entry.threadId,
      targetType: BOARD_THREAD_AGGREGATE_TYPE,
    },
    context.now,
  );

const commit = (
  context: Context,
  request: BoardThreadMutationRequest,
  entry: Entry,
): BoardResult =>
  resultFromCommand(context, request, record(context, request, entry));

const postMessage = (
  context: Context,
  request: Request<"board.message.post">,
): BoardResult => {
  const { as, labels = [], path, text, workspaceId } = request.parameters;
  requireWorkspaceScope(context, workspaceId);
  requireWorkspace(context.database, workspaceId);
  requireWithinLimits({ labels, text });
  const threadId = context.mint.id("thread");
  insertThread(context, {
    author: boardActorOf(context.caller, as),
    boardId: ensureBoard(context, workspaceId),
    labels,
    path,
    text,
    threadId,
  });
  return commit(context, request, {
    eventType: "board.message.posted",
    messageId: threadId,
    path,
    threadId,
  });
};

/** A thread within the caller's reach; a Session sees the threads of its own Workspace. */
const requireThread = (
  context: Context,
  threadId: string,
): { readonly path: string } => {
  const row = context.database
    .prepare(
      `SELECT th.path, b.workspace_id AS workspaceId
       FROM board_threads th JOIN boards b ON b.board_id = th.board_id
       WHERE th.thread_id = ?`,
    )
    .get(threadId);
  const found =
    row === undefined
      ? undefined
      : Schema.decodeUnknownSync(
          Schema.Struct({ path: Schema.String, workspaceId: Schema.String }),
        )(row);
  if (
    found === undefined ||
    (context.caller.session !== undefined &&
      context.caller.session.workspaceId !== found.workspaceId)
  )
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The board thread was not found.",
    );
  return found;
};

/** A reply joins any thread, a task's and a Run ledger task's included; it changes no task state. */
const replyToThread = (
  context: Context,
  request: Request<"board.message.reply">,
): BoardResult => {
  const { as, labels = [], text, threadId } = request.parameters;
  const { path } = requireThread(context, threadId);
  requireWithinLimits({ labels, text });
  const messageId = context.mint.id("message");
  insertMessage(context, {
    author: boardActorOf(context.caller, as),
    id: messageId,
    labels,
    text,
    threadId,
  });
  return commit(context, request, {
    eventType: "board.message.replied",
    messageId,
    path,
    threadId,
  });
};

/**
 * One immediate transaction per command, as the task changes run: a command
 * id already used returns its recorded answer and changes nothing; otherwise
 * the message and its receipt commit together, or nothing does. `sampleNow`
 * reads the clock once the transaction holds the write lock.
 */
export const mutateThread = (
  input: Omit<Context, "now">,
  sampleNow: () => string,
  request: BoardThreadMutationRequest,
): BoardResult =>
  inImmediateTransaction(input.database, () => {
    const context = { ...input, now: sampleNow() };
    const recorded = findPersistedCommand(
      context.database,
      boardCommandIdentity(context.caller, request),
    );
    if (recorded !== undefined)
      return resultFromCommand(context, request, recorded);
    return request.method === "board.message.post"
      ? postMessage(context, request)
      : replyToThread(context, request);
  });
