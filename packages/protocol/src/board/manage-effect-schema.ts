import * as Schema from "effect/Schema";

import { agentIdentifierEffectSchema } from "../agent/effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema as id } from "../envelope/effect-schema.js";

import {
  asField,
  BOARD_TASK_AGGREGATE_TYPE,
  boardTaskEffectSchema,
  needsEffectSchema,
  request,
  revisionEffectSchema,
} from "./task-effect-schema.js";

/**
 * The owner's changes to a board task (BRD-1n): keep it for one Agent or
 * return it to the pool, turn a thread into a task, and replace what a task
 * waits on. A Session never makes them; the operator does.
 */

/**
 * Keeps the task for the Agent `assignee` or the person `personAssignee`,
 * or with `pool` returns it to anyone who can claim it, while no one holds
 * it and it has not finished.
 */
export const boardTaskAssignParametersEffectSchema = Schema.Struct({
  ...asField,
  assignee: Schema.optional(agentIdentifierEffectSchema),
  commandId: id,
  expectedRevision: revisionEffectSchema,
  personAssignee: Schema.optional(id),
  pool: Schema.optional(Schema.Literal(true)),
  taskId: id,
}).check(
  Schema.makeFilter(
    (value) =>
      [value.assignee, value.personAssignee, value.pool].filter(
        (field) => field !== undefined,
      ).length === 1,
    { expected: "assignee, personAssignee or pool, exactly one" },
  ),
);

/**
 * Turns a thread of the Workspace's board, which is not a task, into a task
 * with the same id, root text and author: `ready`, or `waiting` while a task
 * it needs has not completed.
 */
export const boardTaskPromoteParametersEffectSchema = Schema.Struct({
  ...asField,
  commandId: id,
  needs: Schema.optional(needsEffectSchema),
  threadId: id,
  workspaceId: id,
});

/** Replaces every task the task waits on; an empty list leaves it waiting on none. */
export const boardTaskNeedsReplaceParametersEffectSchema = Schema.Struct({
  ...asField,
  commandId: id,
  expectedRevision: revisionEffectSchema,
  needs: needsEffectSchema,
  taskId: id,
});

type ManageResultView = {
  readonly commandId: string;
  readonly method: string;
  readonly receipt: typeof commandReceiptEffectSchema.Type;
  readonly task: typeof boardTaskEffectSchema.Type;
};

/** The receipt names the command, the task and the revision the change made; no one holds the task and it has not finished. */
const binds = (value: ManageResultView): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === BOARD_TASK_AGGREGATE_TYPE &&
  value.receipt.target.id === value.task.id &&
  value.receipt.aggregateRevision === value.task.revision &&
  ["ready", "triage", "waiting"].includes(value.task.state);

const manageResult = <TMethod extends string>(
  method: TMethod,
  holds: (value: ManageResultView) => boolean,
) =>
  Schema.Struct({
    commandId: id,
    delivery: Schema.Literals(["duplicate", "new"]),
    method: Schema.Literal(method),
    receipt: commandReceiptEffectSchema,
    task: boardTaskEffectSchema,
  }).check(
    Schema.makeFilter((value) => binds(value) && holds(value), {
      expected: `a ${method} result bound to its receipt`,
    }),
  );

export const boardTaskAssignResultEffectSchema = manageResult(
  "board.task.assign",
  () => true,
);
/** A promoted thread is a task at its first revision. */
export const boardTaskPromoteResultEffectSchema = manageResult(
  "board.task.promote",
  ({ task }) => task.revision === "1",
);
export const boardTaskNeedsReplaceResultEffectSchema = manageResult(
  "board.task.needs.replace",
  () => true,
);

export const boardManageRequestEffectSchema = Schema.Union([
  request("board.task.assign", boardTaskAssignParametersEffectSchema),
  request(
    "board.task.needs.replace",
    boardTaskNeedsReplaceParametersEffectSchema,
  ),
  request("board.task.promote", boardTaskPromoteParametersEffectSchema),
]);

export const boardManageResultEffectSchema = Schema.Union([
  boardTaskAssignResultEffectSchema,
  boardTaskNeedsReplaceResultEffectSchema,
  boardTaskPromoteResultEffectSchema,
]);
