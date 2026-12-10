import * as Schema from "effect/Schema";

import { agentIdentifierEffectSchema } from "../agent/effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { connectionModelIdEffectSchema } from "../connection/effect-schema.js";
import {
  protocolIdentifierEffectSchema as id,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { goalSpecEffectSchema } from "../goal/effect-schema.js";
import { sessionExecutorKindEffectSchema } from "../session/fields/effect-schema.js";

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

/**
 * A person hands a task to a new Session (TASK-FLOW-1): the executor fields
 * are `session.create`'s but its effort, which stays the executor's
 * default, and none names the Node's default. The command
 * ID leaves room for the `.session` and `.stop` IDs the Node derives.
 */
const delegateChange = {
  commandId: id.check(Schema.isMaxLength(118)),
  connectionId: Schema.optional(id),
  executor: Schema.optional(
    sessionExecutorKindEffectSchema.check(Schema.isMaxLength(63)),
  ),
  expectedRevision: revisionEffectSchema,
  model: Schema.optional(connectionModelIdEffectSchema),
  taskId: id,
};
/** What a delegate preview seals and its confirmation repeats. */
const delegateConfirmation = {
  inputDigest: Schema.String.check(
    Schema.isBetweenLength(64, 64),
    Schema.isPattern(/^[a-f0-9]{64}$/u),
  ),
  proof: Schema.String.check(
    Schema.isBetweenLength(43, 43),
    Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u),
  ),
  validUntil: recordedAtEffectSchema,
};

export const boardTaskDelegatePreviewParametersEffectSchema =
  Schema.Struct(delegateChange);
export const boardTaskDelegateConfirmParametersEffectSchema = Schema.Struct({
  ...delegateChange,
  ...delegateConfirmation,
});
/**
 * The goal draft the new Session would start with, from the task's text and
 * its `- [ ]` lines, and the claim it would hold until it ends, sealed for
 * the confirmation.
 */
export const boardTaskDelegatePreviewResultEffectSchema = Schema.Struct({
  ...delegateChange,
  ...delegateConfirmation,
  claimBinding: Schema.Literal("session"),
  goal: goalSpecEffectSchema,
  method: Schema.Literal("board.task.delegate.preview"),
  workspaceId: id,
});

type ManageResultView = {
  readonly commandId: string;
  readonly method: string;
  readonly receipt: typeof commandReceiptEffectSchema.Type;
  readonly task: typeof boardTaskEffectSchema.Type;
};

/** The receipt names the command, the task and the revision the change made. */
const binds = (value: ManageResultView): boolean =>
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.type === BOARD_TASK_AGGREGATE_TYPE &&
  value.receipt.target.id === value.task.id &&
  value.receipt.aggregateRevision === value.task.revision;

const change = {
  commandId: id,
  delivery: Schema.Literals(["duplicate", "new"]),
  receipt: commandReceiptEffectSchema,
  task: boardTaskEffectSchema,
};

/** An owner's change leaves the task unheld and unfinished. */
const manageResult = <TMethod extends string>(
  method: TMethod,
  holds: (value: ManageResultView) => boolean,
) =>
  Schema.Struct({ ...change, method: Schema.Literal(method) }).check(
    Schema.makeFilter(
      (value) =>
        binds(value) &&
        ["ready", "triage", "waiting"].includes(value.task.state) &&
        holds(value),
      { expected: `a ${method} result bound to its receipt` },
    ),
  );

/** The task as the confirmation left it: claimed until the new Session `sessionId` ends. */
export const boardTaskDelegateConfirmResultEffectSchema = Schema.Struct({
  ...change,
  method: Schema.Literal("board.task.delegate.confirm"),
  sessionId: id,
}).check(
  Schema.makeFilter(
    (value) =>
      binds(value) &&
      value.task.state === "claimed" &&
      value.task.claim?.binding === "session" &&
      value.task.claim.claimant.kind === "session" &&
      value.task.claim.claimant.sessionId === value.sessionId,
    { expected: "a delegated task claimed for its Session" },
  ),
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
  request(
    "board.task.delegate.preview",
    boardTaskDelegatePreviewParametersEffectSchema,
  ),
  request(
    "board.task.delegate.confirm",
    boardTaskDelegateConfirmParametersEffectSchema,
  ),
]);

export const boardManageResultEffectSchema = Schema.Union([
  boardTaskDelegateConfirmResultEffectSchema,
  boardTaskDelegatePreviewResultEffectSchema,
  boardTaskAssignResultEffectSchema,
  boardTaskNeedsReplaceResultEffectSchema,
  boardTaskPromoteResultEffectSchema,
]);
