import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema as id } from "../../envelope/effect-schema.js";
import { boardMessageEffectSchema } from "../model/effect-schema.js";

import {
  BOARD_TASK_AGGREGATE_TYPE,
  boardTaskActivityEffectSchema,
  boardTaskEffectSchema,
  boardTaskSummaryEffectSchema,
  claimTokenEffectSchema,
  MAX_BOARD_TASK_PAGE_SIZE,
  MAX_BOARD_THREAD_MESSAGES,
} from "./record-effect-schema.js";
import { replyCountEffectSchema } from "./request-effect-schema.js";

const mutation = {
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  receipt: commandReceiptEffectSchema,
  task: boardTaskEffectSchema,
};

type MutationView = {
  readonly commandId: string;
  readonly method: string;
  readonly receipt: typeof commandReceiptEffectSchema.Type;
  readonly task: { readonly id: string; readonly revision: string };
};
/** The receipt names the command, the task and the revision the change made. */
const receiptBinds = (value: MutationView): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === BOARD_TASK_AGGREGATE_TYPE &&
  value.receipt.target.id === value.task.id &&
  value.receipt.aggregateRevision === value.task.revision;

const mutationResult = <TMethod extends string>(
  method: TMethod,
  state: (task: typeof boardTaskEffectSchema.Type) => boolean,
) =>
  Schema.Struct({
    ...mutation,
    method: Schema.Literal(method),
  }).check(
    Schema.makeFilter((value) => receiptBinds(value) && state(value.task), {
      expected: `a ${method} result bound to its receipt`,
    }),
  );

const isState =
  (expected: string) =>
  (task: { readonly state: string }): boolean =>
    task.state === expected;

/** A task it needs to wait on leaves a created or reopened task `waiting`. */
const readyOrWaiting = (task: { readonly state: string }): boolean =>
  task.state === "ready" || task.state === "waiting";

export const boardTaskCreateResultEffectSchema = mutationResult(
  "board.task.create",
  (task) =>
    (readyOrWaiting(task) || task.state === "triage") && task.revision === "1",
);
export const boardTaskClaimResultEffectSchema = Schema.Struct({
  ...mutation,
  claimToken: claimTokenEffectSchema,
  method: Schema.Literal("board.task.claim"),
}).check(
  Schema.makeFilter(
    (value) => receiptBinds(value) && value.task.claim !== undefined,
    { expected: "a claimed task bound to its receipt" },
  ),
);
export const boardTaskRenewResultEffectSchema = mutationResult(
  "board.task.renew",
  (task) => task.claim !== undefined,
);
export const boardTaskReleaseResultEffectSchema = mutationResult(
  "board.task.release",
  isState("ready"),
);
export const boardTaskCompleteResultEffectSchema = mutationResult(
  "board.task.complete",
  isState("completed"),
);
export const boardTaskFailResultEffectSchema = mutationResult(
  "board.task.fail",
  isState("failed"),
);
export const boardTaskCancelResultEffectSchema = mutationResult(
  "board.task.cancel",
  isState("cancelled"),
);
export const boardTaskReopenResultEffectSchema = mutationResult(
  "board.task.reopen",
  readyOrWaiting,
);
export const boardTaskUpdateResultEffectSchema = mutationResult(
  "board.task.update",
  () => true,
);

/** Oldest first; a list by Project alone may span its Workspaces. */
export const boardTaskListResultEffectSchema = Schema.Struct({
  items: Schema.Array(boardTaskSummaryEffectSchema).check(
    Schema.isMaxLength(MAX_BOARD_TASK_PAGE_SIZE),
  ),
  method: Schema.Literal("board.task.list"),
  nextCursor: Schema.optional(id),
}).check(
  Schema.makeFilter(
    (value) => value.nextCursor === undefined || value.items.length > 0,
    { expected: "a cursor only after items" },
  ),
);
/**
 * One page of the task's thread, root first on the first page; `nextCursor`
 * names where the next page starts. `activity` holds the task's newest
 * entries, oldest first.
 */
export const boardTaskShowResultEffectSchema = Schema.Struct({
  activity: Schema.Array(boardTaskActivityEffectSchema).check(
    Schema.isMaxLength(MAX_BOARD_THREAD_MESSAGES),
  ),
  messages: Schema.Array(boardMessageEffectSchema).check(
    Schema.isMaxLength(MAX_BOARD_THREAD_MESSAGES),
  ),
  method: Schema.Literal("board.task.show"),
  nextCursor: Schema.optional(id),
  /** Every reply the thread has, on this page or not. */
  replyCount: replyCountEffectSchema,
  task: boardTaskEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.messages.every((message) => message.threadId === value.task.id) &&
      (value.nextCursor === undefined || value.messages.length > 0),
    { expected: "the task's own messages, and a cursor only after messages" },
  ),
);

export const boardResultEffectSchema = Schema.Union([
  boardTaskCancelResultEffectSchema,
  boardTaskClaimResultEffectSchema,
  boardTaskCompleteResultEffectSchema,
  boardTaskCreateResultEffectSchema,
  boardTaskFailResultEffectSchema,
  boardTaskListResultEffectSchema,
  boardTaskReleaseResultEffectSchema,
  boardTaskRenewResultEffectSchema,
  boardTaskReopenResultEffectSchema,
  boardTaskShowResultEffectSchema,
  boardTaskUpdateResultEffectSchema,
]);
