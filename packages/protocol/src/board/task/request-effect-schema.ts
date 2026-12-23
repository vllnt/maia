import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema as id } from "../../envelope/effect-schema.js";
import {
  boardAgentNameEffectSchema,
  boardPathEffectSchema,
  boardTaskLaneStateEffectSchema,
  boardTaskStateEffectSchema,
  boardTextEffectSchema,
} from "../model/effect-schema.js";

import {
  BOARD_TASK_UPDATE_FIELDS,
  boardTaskPriorityEffectSchema,
  claimTokenEffectSchema,
  labelsEffectSchema,
  leaseSecondsEffectSchema,
  MAX_BOARD_TASK_PAGE_SIZE,
  MAX_BOARD_THREAD_MESSAGES,
  needsEffectSchema,
  outcomeEffectSchema,
  revisionEffectSchema,
} from "./record-effect-schema.js";

/** The agent a principal's request acts as: `<agent> via <principal>`; it never adds access. */
export const asField = { as: Schema.optional(boardAgentNameEffectSchema) };
const changeFields = { commandId: id, expectedRevision: revisionEffectSchema };

/** A task's text: board text with more than whitespace, since a delegation makes it the goal of a Session. */
export const boardTaskTextEffectSchema = boardTextEffectSchema.check(
  Schema.makeFilter((value) => value.trim().length > 0, {
    expected: "task text that is not only whitespace",
  }),
);

/** A root message at a path: what a post and a task both start from. */
export const postFields = {
  ...asField,
  commandId: id,
  labels: Schema.optional(labelsEffectSchema),
  path: boardPathEffectSchema,
  text: boardTextEffectSchema,
  workspaceId: id,
};

/**
 * What a Session's create tool takes: the create input before priority and
 * triage, so the tool's wire does not change. `board.task.create` itself
 * lets a Session file into triage, and refuses a Session's priority.
 */
export const boardTaskCreateToolInputEffectSchema = Schema.Struct({
  ...postFields,
  needs: Schema.optional(needsEffectSchema),
  text: boardTaskTextEffectSchema,
});

/**
 * A task starts `waiting` while a task it needs has not completed, else
 * `ready`; with `triage` it starts in triage until a person accepts it.
 */
export const boardTaskCreateParametersEffectSchema = Schema.Struct({
  ...boardTaskCreateToolInputEffectSchema.fields,
  priority: Schema.optional(boardTaskPriorityEffectSchema),
  triage: Schema.optional(Schema.Literal(true)),
});

/**
 * One task by id at its revision, or the first ready task under `path`
 * (whole segments) whose labels include every label given: the highest
 * priority, then the oldest.
 */
export const boardTaskClaimParametersEffectSchema = Schema.Struct({
  ...asField,
  commandId: id,
  expectedRevision: Schema.optional(revisionEffectSchema),
  labels: Schema.optional(labelsEffectSchema),
  leaseSeconds: Schema.optional(leaseSecondsEffectSchema),
  path: Schema.optional(boardPathEffectSchema),
  taskId: Schema.optional(id),
  workspaceId: Schema.optional(id),
}).check(
  Schema.makeFilter(
    (value) =>
      value.taskId === undefined
        ? value.expectedRevision === undefined &&
          value.workspaceId !== undefined &&
          value.path !== undefined
        : value.expectedRevision !== undefined &&
          value.workspaceId === undefined &&
          value.path === undefined &&
          value.labels === undefined,
    {
      expected:
        "taskId with expectedRevision, or workspaceId with path and optional labels",
    },
  ),
);

const settleFields = {
  ...asField,
  ...changeFields,
  claimToken: claimTokenEffectSchema,
  taskId: id,
};

export const boardTaskRenewParametersEffectSchema = Schema.Struct({
  ...settleFields,
  leaseSeconds: Schema.optional(leaseSecondsEffectSchema),
});
export const boardTaskReleaseParametersEffectSchema =
  Schema.Struct(settleFields);
export const boardTaskCompleteParametersEffectSchema = Schema.Struct({
  ...settleFields,
  result: Schema.optional(outcomeEffectSchema),
});
export const boardTaskFailParametersEffectSchema = Schema.Struct({
  ...settleFields,
  reason: outcomeEffectSchema,
});
export const boardTaskCancelParametersEffectSchema = Schema.Struct({
  ...asField,
  ...changeFields,
  taskId: id,
});
export const boardTaskReopenParametersEffectSchema =
  boardTaskCancelParametersEffectSchema;

/**
 * A person's change to a task's text, labels, path or priority, or a move
 * of its state: `accepted` takes a triage or blocked task to the backlog
 * (`ready`, or `waiting` on a need), `in_review` and `claimed` move a held
 * task to review and back. Each records an `updated` activity entry.
 */
export const boardTaskUpdateParametersEffectSchema = Schema.Struct({
  ...asField,
  ...changeFields,
  labels: Schema.optional(labelsEffectSchema),
  path: Schema.optional(boardPathEffectSchema),
  priority: Schema.optional(boardTaskPriorityEffectSchema),
  state: Schema.optional(Schema.Literals(["accepted", "claimed", "in_review"])),
  taskId: id,
  text: Schema.optional(boardTaskTextEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      BOARD_TASK_UPDATE_FIELDS.some((field) => value[field] !== undefined),
    { expected: "at least one of labels, path, priority, state or text" },
  ),
);

/**
 * A Workspace's tasks, the tasks a Session holds (`sessionId`), the tasks
 * any Session of a Project holds (`projectId`), or every task on the boards
 * of a Project's Workspaces, held or not (`inProjectId`); filters given
 * together intersect. A list by Project alone spans the Project's Workspaces.
 */
const listParameters = <TState extends Schema.Top>(state: TState) =>
  Schema.Struct({
    afterCursor: Schema.optional(id),
    /** The tasks on the boards of this Project's Workspaces, whoever holds them. */
    inProjectId: Schema.optional(id),
    /** Every label given must be on the task. */
    labels: Schema.optional(labelsEffectSchema),
    limit: Schema.optional(
      Schema.Int.check(
        Schema.isBetween({ maximum: MAX_BOARD_TASK_PAGE_SIZE, minimum: 1 }),
      ),
    ),
    /** The path and every path below it, on whole segments. */
    path: Schema.optional(boardPathEffectSchema),
    projectId: Schema.optional(id),
    sessionId: Schema.optional(id),
    state: Schema.optional(state),
    workspaceId: Schema.optional(id),
  }).check(
    Schema.makeFilter(
      (value) =>
        value.workspaceId !== undefined ||
        value.sessionId !== undefined ||
        value.projectId !== undefined ||
        value.inProjectId !== undefined,
      { expected: "a workspaceId, sessionId, projectId or inProjectId" },
    ),
  );
export const boardTaskListParametersEffectSchema = listParameters(
  boardTaskStateEffectSchema,
);
/** What a Session's list tool takes: the lane states, without intake and review. */
export const boardTaskListToolInputEffectSchema = listParameters(
  boardTaskLaneStateEffectSchema,
);
/** A page of a thread's messages: after a cursor, at most `limit`. A task's thread pages as any other thread does. */
export const messagePageFields = {
  afterCursor: Schema.optional(id),
  limit: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: MAX_BOARD_THREAD_MESSAGES, minimum: 1 }),
    ),
  ),
};
/** A thread's replies: its messages after the root. */
export const replyCountEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);
export const boardTaskShowParametersEffectSchema = Schema.Struct({
  ...messagePageFields,
  taskId: id,
});

export const request = <TMethod extends string, TParameters extends Schema.Top>(
  method: TMethod,
  parameters: TParameters,
) => Schema.Struct({ method: Schema.Literal(method), parameters });

export const boardRequestEffectSchema = Schema.Union([
  request("board.task.cancel", boardTaskCancelParametersEffectSchema),
  request("board.task.claim", boardTaskClaimParametersEffectSchema),
  request("board.task.complete", boardTaskCompleteParametersEffectSchema),
  request("board.task.create", boardTaskCreateParametersEffectSchema),
  request("board.task.fail", boardTaskFailParametersEffectSchema),
  request("board.task.list", boardTaskListParametersEffectSchema),
  request("board.task.release", boardTaskReleaseParametersEffectSchema),
  request("board.task.renew", boardTaskRenewParametersEffectSchema),
  request("board.task.reopen", boardTaskReopenParametersEffectSchema),
  request("board.task.show", boardTaskShowParametersEffectSchema),
  request("board.task.update", boardTaskUpdateParametersEffectSchema),
]);
