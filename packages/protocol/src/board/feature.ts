import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

import {
  BOARD_MESSAGE_POST_OPERATION,
  BOARD_MESSAGE_REPLY_OPERATION,
  BOARD_PATH_READ_OPERATION,
  BOARD_THREAD_SHOW_OPERATION,
} from "./operations/message/index.js";
import {
  BOARD_TASK_ASSIGN_OPERATION,
  BOARD_TASK_DELEGATE_CONFIRM_OPERATION,
  BOARD_TASK_DELEGATE_PREVIEW_OPERATION,
  BOARD_TASK_NEEDS_REPLACE_OPERATION,
  BOARD_TASK_PROMOTE_OPERATION,
  BOARD_TASK_UPDATE_OPERATION,
} from "./operations/owner/index.js";
import {
  BOARD_TASK_CANCEL_OPERATION,
  BOARD_TASK_CLAIM_OPERATION,
  BOARD_TASK_COMPLETE_OPERATION,
  BOARD_TASK_CREATE_OPERATION,
  BOARD_TASK_FAIL_OPERATION,
  BOARD_TASK_LIST_OPERATION,
  BOARD_TASK_PLAN_OPERATION,
  BOARD_TASK_RELEASE_OPERATION,
  BOARD_TASK_RENEW_OPERATION,
  BOARD_TASK_REOPEN_OPERATION,
  BOARD_TASK_SHOW_OPERATION,
} from "./operations/task/index.js";

/**
 * Board tasks with claim and lease (BRD-1b, D-243). Every change to a task
 * names the revision it expects (a create has none yet) and carries a
 * command ID, and each one has an
 * inverse (release, reopen), so it takes one step with a receipt and no
 * confirmation. A claim holds a task under a lease; renew, release, complete
 * and fail carry the claim's token, and a lost claim changes nothing.
 *
 * A plan (BRD-1c) creates up to 32 tasks under one command ID, each waiting
 * on the tasks it needs; a replay creates none, and a plan the Node refuses
 * creates none. Every planned task is a task, so a person cancels each one
 * alone.
 *
 * The owner's changes (BRD-1n): assign keeps a task for one Agent or
 * returns it to the pool, promote turns a thread into a task, and needs
 * replace changes what a task waits on. Each has an inverse (another assign,
 * a cancel, another replace); no Session makes them.
 *
 * A person's update (TASK-MODEL-1) changes a task's text, labels, path or
 * priority, or accepts it from triage, under its revision; another update
 * undoes it, and no Session makes one.
 *
 * Board messages (BRD-1m): post starts a thread and reply adds to one, each
 * with a command ID and a receipt; path read and thread show are reads.
 *
 * Delegation (TASK-FLOW-1) starts a Session and spends its budget, so a
 * person previews it and confirms that exact preview; a Session never
 * confirms one.
 *
 * Each operation's descriptor is the one in its own file under
 * `operations/`: `task/` the task and claim operations, `owner/` the
 * owner's changes and delegation, `message/` the message and thread
 * operations. This list fixes their registry order.
 */
export const BOARD_FEATURE_OPERATIONS = [
  BOARD_TASK_CREATE_OPERATION,
  BOARD_TASK_PLAN_OPERATION,
  BOARD_TASK_CLAIM_OPERATION,
  BOARD_TASK_RENEW_OPERATION,
  BOARD_TASK_RELEASE_OPERATION,
  BOARD_TASK_COMPLETE_OPERATION,
  BOARD_TASK_FAIL_OPERATION,
  BOARD_TASK_CANCEL_OPERATION,
  BOARD_TASK_REOPEN_OPERATION,
  BOARD_TASK_ASSIGN_OPERATION,
  BOARD_TASK_PROMOTE_OPERATION,
  BOARD_TASK_NEEDS_REPLACE_OPERATION,
  BOARD_TASK_UPDATE_OPERATION,
  BOARD_TASK_DELEGATE_PREVIEW_OPERATION,
  BOARD_TASK_DELEGATE_CONFIRM_OPERATION,
  BOARD_TASK_LIST_OPERATION,
  BOARD_TASK_SHOW_OPERATION,
  BOARD_MESSAGE_POST_OPERATION,
  BOARD_MESSAGE_REPLY_OPERATION,
  BOARD_PATH_READ_OPERATION,
  BOARD_THREAD_SHOW_OPERATION,
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const BOARD_FEATURE: MaiaOperationsFeature<
  "board",
  typeof BOARD_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "board",
  operations: BOARD_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/board/v1",
});
