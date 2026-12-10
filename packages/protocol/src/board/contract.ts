import type { RunLedgerTaskSummary } from "../run-ledger/index.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  boardTaskAssignParametersEffectSchema,
  boardTaskAssignResultEffectSchema,
  boardTaskNeedsReplaceParametersEffectSchema,
  boardTaskNeedsReplaceResultEffectSchema,
  boardTaskPromoteParametersEffectSchema,
  boardTaskPromoteResultEffectSchema,
} from "./manage-effect-schema.js";
import {
  BOARD_SCHEMA_VERSION as schemaVersion,
  BOARD_TASK_STATE_OF_LEDGER_STATE as stateOfLedgerState,
  boardActorEffectSchema,
  boardEffectSchema,
  boardLimitsEffectSchema,
  boardMessageEffectSchema,
  boardMessageLimitRefusal as messageLimitRefusal,
  boardPathEffectSchema,
  boardTaskStateEffectSchema,
  boardThreadEffectSchema,
  DEFAULT_BOARD_LIMITS as defaultLimits,
  MAX_BOARD_LABELS as maximumLabels,
  MAX_BOARD_LINKS as maximumLinks,
  MAX_BOARD_MESSAGE_BYTES as maximumMessageBytes,
  MAX_BOARD_PATH_LENGTH as maximumPathLength,
} from "./model-effect-schema.js";
import {
  BOARD_AGGREGATE_TYPE as boardAggregateType,
  boardPlanRefusal as planRefusal,
  boardPlanTaskEffectSchema,
  boardTaskPlanParametersEffectSchema,
  boardTaskPlanResultEffectSchema,
  MAX_BOARD_PLAN_JSON_BYTES as maximumPlanJsonBytes,
  MAX_BOARD_PLAN_TASKS as maximumPlanTasks,
  MAX_BOARD_PLAN_TEXT_BYTES as maximumPlanTextBytes,
} from "./plan-effect-schema.js";
import {
  BOARD_TASK_AGGREGATE_TYPE as taskAggregateType,
  BOARD_TASK_PRIORITIES as priorities,
  boardClaimEffectSchema,
  boardHeldTaskEffectSchema,
  boardTaskActivityEffectSchema,
  boardTaskCancelParametersEffectSchema,
  boardTaskCancelResultEffectSchema,
  boardTaskClaimParametersEffectSchema,
  boardTaskClaimResultEffectSchema,
  boardTaskCompleteParametersEffectSchema,
  boardTaskCompleteResultEffectSchema,
  boardTaskCreateParametersEffectSchema,
  boardTaskCreateResultEffectSchema,
  boardTaskEffectSchema,
  boardTaskFailParametersEffectSchema,
  boardTaskFailResultEffectSchema,
  boardTaskListParametersEffectSchema,
  boardTaskListResultEffectSchema,
  boardTaskReleaseParametersEffectSchema,
  boardTaskReleaseResultEffectSchema,
  boardTaskRenewParametersEffectSchema,
  boardTaskRenewResultEffectSchema,
  boardTaskReopenParametersEffectSchema,
  boardTaskReopenResultEffectSchema,
  boardTaskShowParametersEffectSchema,
  boardTaskShowResultEffectSchema,
  boardTaskSummaryEffectSchema,
  boardTaskUpdateParametersEffectSchema,
  boardTaskUpdateResultEffectSchema,
  DEFAULT_BOARD_LEASE_SECONDS as defaultLeaseSeconds,
  MAX_BOARD_HELD_TASKS as maximumHeldTasks,
  MAX_BOARD_LEASE_SECONDS as maximumLeaseSeconds,
  MAX_BOARD_OUTCOME_BYTES as maximumOutcomeBytes,
  MAX_BOARD_TASK_NEEDS as maximumTaskNeeds,
  MAX_BOARD_TASK_PAGE_SIZE as maximumTaskPageSize,
  MAX_BOARD_TASK_TITLE_LENGTH as maximumTitleLength,
  MAX_BOARD_THREAD_MESSAGES as maximumThreadMessages,
  MIN_BOARD_LEASE_SECONDS as minimumLeaseSeconds,
} from "./task-effect-schema.js";
import {
  BOARD_THREAD_AGGREGATE_TYPE as threadAggregateType,
  boardMessagePostParametersEffectSchema,
  boardMessagePostResultEffectSchema,
  boardMessageReplyParametersEffectSchema,
  boardMessageReplyResultEffectSchema,
  boardPathReadParametersEffectSchema,
  boardPathReadResultEffectSchema,
  boardThreadShowParametersEffectSchema,
  boardThreadShowResultEffectSchema,
  boardThreadSummaryEffectSchema,
  MAX_BOARD_THREAD_PAGE_SIZE as maximumThreadPageSize,
} from "./thread-effect-schema.js";

/**
 * Typed failures a board client can branch on. `claim_lost`: the lease ran
 * out, the claimant's Session ended or another claim took the task, so the
 * settle changed nothing. `board_revision_conflict`: the task moved past the
 * revision the request named. `board_state_conflict`: the task is in a state
 * the change does not start from. `board_no_ready_task`: nothing under the
 * path is ready. `board_ledger_owned`: `run.ledger.*` owns a Run ledger
 * task's changes, and a board task cannot wait on one.
 * `board_plan_invalid`: a plan's keys or needs do not form a graph, or a
 * need names no key of the plan and no task on the board; nothing was
 * created. `board_task_assigned`: the task waits for another Agent or a
 * person, or every task a ready claim found waits for one.
 * `board_needs_invalid`: a create, promote or needs change would make a
 * cycle or pass a bound of the board graph check; nothing changed.
 */
export const BOARD_ERROR_CODES = [
  "board_limit_exceeded",
  "board_ledger_owned",
  "board_needs_invalid",
  "board_no_ready_task",
  "board_plan_invalid",
  "board_revision_conflict",
  "board_state_conflict",
  "board_task_assigned",
  "claim_lost",
] as const;
export type BoardErrorCode = (typeof BOARD_ERROR_CODES)[number];

const make = makeEffectRuntimeSchema;

export const boardSchema = make(boardEffectSchema);
export type Board = InferRuntimeSchema<typeof boardSchema>;
export const boardPathSchema = make(boardPathEffectSchema);
export type BoardPath = InferRuntimeSchema<typeof boardPathSchema>;
export const boardThreadSchema = make(boardThreadEffectSchema);
export type BoardThread = InferRuntimeSchema<typeof boardThreadSchema>;
export const boardMessageSchema = make(boardMessageEffectSchema);
export type BoardMessage = InferRuntimeSchema<typeof boardMessageSchema>;
export const boardTaskStateSchema = make(boardTaskStateEffectSchema);
export type BoardTaskState = InferRuntimeSchema<typeof boardTaskStateSchema>;
export const boardActorSchema = make(boardActorEffectSchema);
export type BoardActor = InferRuntimeSchema<typeof boardActorSchema>;
export const boardLimitsSchema = make(boardLimitsEffectSchema);
export type BoardLimits = InferRuntimeSchema<typeof boardLimitsSchema>;

export const boardClaimSchema = make(boardClaimEffectSchema);
export type BoardClaim = InferRuntimeSchema<typeof boardClaimSchema>;
export const boardHeldTaskSchema = make(boardHeldTaskEffectSchema);
export type BoardHeldTask = InferRuntimeSchema<typeof boardHeldTaskSchema>;
export const boardTaskSummarySchema = make(boardTaskSummaryEffectSchema);
export type BoardTaskSummary = InferRuntimeSchema<
  typeof boardTaskSummarySchema
>;
export const boardTaskSchema = make(boardTaskEffectSchema);
export type BoardTask = InferRuntimeSchema<typeof boardTaskSchema>;

export const boardTaskCreateParametersSchema = make(
  boardTaskCreateParametersEffectSchema,
);
export type BoardTaskCreateParameters = InferRuntimeSchema<
  typeof boardTaskCreateParametersSchema
>;
export const boardTaskClaimParametersSchema = make(
  boardTaskClaimParametersEffectSchema,
);
export type BoardTaskClaimParameters = InferRuntimeSchema<
  typeof boardTaskClaimParametersSchema
>;
export const boardTaskRenewParametersSchema = make(
  boardTaskRenewParametersEffectSchema,
);
export type BoardTaskRenewParameters = InferRuntimeSchema<
  typeof boardTaskRenewParametersSchema
>;
export const boardTaskReleaseParametersSchema = make(
  boardTaskReleaseParametersEffectSchema,
);
export type BoardTaskReleaseParameters = InferRuntimeSchema<
  typeof boardTaskReleaseParametersSchema
>;
export const boardTaskCompleteParametersSchema = make(
  boardTaskCompleteParametersEffectSchema,
);
export type BoardTaskCompleteParameters = InferRuntimeSchema<
  typeof boardTaskCompleteParametersSchema
>;
export const boardTaskFailParametersSchema = make(
  boardTaskFailParametersEffectSchema,
);
export type BoardTaskFailParameters = InferRuntimeSchema<
  typeof boardTaskFailParametersSchema
>;
export const boardTaskCancelParametersSchema = make(
  boardTaskCancelParametersEffectSchema,
);
export type BoardTaskCancelParameters = InferRuntimeSchema<
  typeof boardTaskCancelParametersSchema
>;
export const boardTaskReopenParametersSchema = make(
  boardTaskReopenParametersEffectSchema,
);
export type BoardTaskReopenParameters = InferRuntimeSchema<
  typeof boardTaskReopenParametersSchema
>;
export const boardTaskListParametersSchema = make(
  boardTaskListParametersEffectSchema,
);
export type BoardTaskListParameters = InferRuntimeSchema<
  typeof boardTaskListParametersSchema
>;
export const boardTaskShowParametersSchema = make(
  boardTaskShowParametersEffectSchema,
);
export type BoardTaskShowParameters = InferRuntimeSchema<
  typeof boardTaskShowParametersSchema
>;

export const boardTaskCreateResultSchema = make(
  boardTaskCreateResultEffectSchema,
);
export type BoardTaskCreateResult = InferRuntimeSchema<
  typeof boardTaskCreateResultSchema
>;
export const boardTaskClaimResultSchema = make(
  boardTaskClaimResultEffectSchema,
);
export type BoardTaskClaimResult = InferRuntimeSchema<
  typeof boardTaskClaimResultSchema
>;
export const boardTaskRenewResultSchema = make(
  boardTaskRenewResultEffectSchema,
);
export type BoardTaskRenewResult = InferRuntimeSchema<
  typeof boardTaskRenewResultSchema
>;
export const boardTaskReleaseResultSchema = make(
  boardTaskReleaseResultEffectSchema,
);
export type BoardTaskReleaseResult = InferRuntimeSchema<
  typeof boardTaskReleaseResultSchema
>;
export const boardTaskCompleteResultSchema = make(
  boardTaskCompleteResultEffectSchema,
);
export type BoardTaskCompleteResult = InferRuntimeSchema<
  typeof boardTaskCompleteResultSchema
>;
export const boardTaskFailResultSchema = make(boardTaskFailResultEffectSchema);
export type BoardTaskFailResult = InferRuntimeSchema<
  typeof boardTaskFailResultSchema
>;
export const boardTaskCancelResultSchema = make(
  boardTaskCancelResultEffectSchema,
);
export type BoardTaskCancelResult = InferRuntimeSchema<
  typeof boardTaskCancelResultSchema
>;
export const boardTaskReopenResultSchema = make(
  boardTaskReopenResultEffectSchema,
);
export type BoardTaskReopenResult = InferRuntimeSchema<
  typeof boardTaskReopenResultSchema
>;
export const boardTaskListResultSchema = make(boardTaskListResultEffectSchema);
export type BoardTaskListResult = InferRuntimeSchema<
  typeof boardTaskListResultSchema
>;
export const boardTaskShowResultSchema = make(boardTaskShowResultEffectSchema);
export type BoardTaskShowResult = InferRuntimeSchema<
  typeof boardTaskShowResultSchema
>;

export const boardPlanTaskSchema = make(boardPlanTaskEffectSchema);
export type BoardPlanTask = InferRuntimeSchema<typeof boardPlanTaskSchema>;
export const boardTaskPlanParametersSchema = make(
  boardTaskPlanParametersEffectSchema,
);
export type BoardTaskPlanParameters = InferRuntimeSchema<
  typeof boardTaskPlanParametersSchema
>;
export const boardTaskPlanResultSchema = make(boardTaskPlanResultEffectSchema);
export type BoardTaskPlanResult = InferRuntimeSchema<
  typeof boardTaskPlanResultSchema
>;

export const boardTaskAssignParametersSchema = make(
  boardTaskAssignParametersEffectSchema,
);
export type BoardTaskAssignParameters = InferRuntimeSchema<
  typeof boardTaskAssignParametersSchema
>;
export const boardTaskAssignResultSchema = make(
  boardTaskAssignResultEffectSchema,
);
export type BoardTaskAssignResult = InferRuntimeSchema<
  typeof boardTaskAssignResultSchema
>;
export const boardTaskPromoteParametersSchema = make(
  boardTaskPromoteParametersEffectSchema,
);
export type BoardTaskPromoteParameters = InferRuntimeSchema<
  typeof boardTaskPromoteParametersSchema
>;
export const boardTaskPromoteResultSchema = make(
  boardTaskPromoteResultEffectSchema,
);
export type BoardTaskPromoteResult = InferRuntimeSchema<
  typeof boardTaskPromoteResultSchema
>;
export const boardTaskNeedsReplaceParametersSchema = make(
  boardTaskNeedsReplaceParametersEffectSchema,
);
export type BoardTaskNeedsReplaceParameters = InferRuntimeSchema<
  typeof boardTaskNeedsReplaceParametersSchema
>;
export const boardTaskNeedsReplaceResultSchema = make(
  boardTaskNeedsReplaceResultEffectSchema,
);
export type BoardTaskNeedsReplaceResult = InferRuntimeSchema<
  typeof boardTaskNeedsReplaceResultSchema
>;
export const boardTaskUpdateParametersSchema = make(
  boardTaskUpdateParametersEffectSchema,
);
export type BoardTaskUpdateParameters = InferRuntimeSchema<
  typeof boardTaskUpdateParametersSchema
>;
export const boardTaskUpdateResultSchema = make(
  boardTaskUpdateResultEffectSchema,
);
export type BoardTaskUpdateResult = InferRuntimeSchema<
  typeof boardTaskUpdateResultSchema
>;
export type BoardTaskPriority = BoardTaskSummary["priority"];
export const boardTaskActivitySchema = make(boardTaskActivityEffectSchema);
export type BoardTaskActivity = InferRuntimeSchema<
  typeof boardTaskActivitySchema
>;

export const boardThreadSummarySchema = make(boardThreadSummaryEffectSchema);
export type BoardThreadSummary = InferRuntimeSchema<
  typeof boardThreadSummarySchema
>;
export const boardMessagePostParametersSchema = make(
  boardMessagePostParametersEffectSchema,
);
export type BoardMessagePostParameters = InferRuntimeSchema<
  typeof boardMessagePostParametersSchema
>;
export const boardMessageReplyParametersSchema = make(
  boardMessageReplyParametersEffectSchema,
);
export type BoardMessageReplyParameters = InferRuntimeSchema<
  typeof boardMessageReplyParametersSchema
>;
export const boardPathReadParametersSchema = make(
  boardPathReadParametersEffectSchema,
);
export type BoardPathReadParameters = InferRuntimeSchema<
  typeof boardPathReadParametersSchema
>;
export const boardThreadShowParametersSchema = make(
  boardThreadShowParametersEffectSchema,
);
export type BoardThreadShowParameters = InferRuntimeSchema<
  typeof boardThreadShowParametersSchema
>;
export const boardMessagePostResultSchema = make(
  boardMessagePostResultEffectSchema,
);
export type BoardMessagePostResult = InferRuntimeSchema<
  typeof boardMessagePostResultSchema
>;
export const boardMessageReplyResultSchema = make(
  boardMessageReplyResultEffectSchema,
);
export type BoardMessageReplyResult = InferRuntimeSchema<
  typeof boardMessageReplyResultSchema
>;
export const boardPathReadResultSchema = make(boardPathReadResultEffectSchema);
export type BoardPathReadResult = InferRuntimeSchema<
  typeof boardPathReadResultSchema
>;
export const boardThreadShowResultSchema = make(
  boardThreadShowResultEffectSchema,
);
export type BoardThreadShowResult = InferRuntimeSchema<
  typeof boardThreadShowResultSchema
>;

// Keep public declarations independent of the private Effect schema module.
export const BOARD_SCHEMA_VERSION: "maia.board/v1" = schemaVersion;
export const BOARD_TASK_STATE_OF_LEDGER_STATE: Readonly<
  Record<RunLedgerTaskSummary["state"], BoardTaskState>
> = stateOfLedgerState;
export const DEFAULT_BOARD_LIMITS: BoardLimits = defaultLimits;
export const MAX_BOARD_LABELS: number = maximumLabels;
export const MAX_BOARD_LINKS: number = maximumLinks;
export const MAX_BOARD_MESSAGE_BYTES: number = maximumMessageBytes;
export const MAX_BOARD_PATH_LENGTH: number = maximumPathLength;
export const BOARD_TASK_AGGREGATE_TYPE: "board_task" = taskAggregateType;
/** A ready claim's order, first to last. */
export const BOARD_TASK_PRIORITIES: readonly [
  "urgent",
  "high",
  "normal",
  "low",
] = priorities;
export const DEFAULT_BOARD_LEASE_SECONDS: number = defaultLeaseSeconds;
export const MIN_BOARD_LEASE_SECONDS: number = minimumLeaseSeconds;
export const MAX_BOARD_LEASE_SECONDS: number = maximumLeaseSeconds;
export const MAX_BOARD_HELD_TASKS: number = maximumHeldTasks;
export const MAX_BOARD_OUTCOME_BYTES: number = maximumOutcomeBytes;
export const MAX_BOARD_TASK_PAGE_SIZE: number = maximumTaskPageSize;
export const MAX_BOARD_TASK_TITLE_LENGTH: number = maximumTitleLength;
export const MAX_BOARD_THREAD_MESSAGES: number = maximumThreadMessages;
export const BOARD_THREAD_AGGREGATE_TYPE: "board_thread" = threadAggregateType;
export const MAX_BOARD_THREAD_PAGE_SIZE: number = maximumThreadPageSize;
export const BOARD_AGGREGATE_TYPE: "board" = boardAggregateType;
export const MAX_BOARD_PLAN_JSON_BYTES: number = maximumPlanJsonBytes;
export const MAX_BOARD_PLAN_TASKS: number = maximumPlanTasks;
export const MAX_BOARD_PLAN_TEXT_BYTES: number = maximumPlanTextBytes;
export const MAX_BOARD_TASK_NEEDS: number = maximumTaskNeeds;
export const boardPlanRefusal: (
  tasks: readonly Pick<BoardPlanTask, "key" | "needs">[],
) => string | undefined = planRefusal;
type MessageDraft = {
  readonly labels: readonly unknown[];
  readonly links: readonly unknown[];
  readonly text: string;
};
export const boardMessageLimitRefusal: (
  message: MessageDraft,
  limits: BoardLimits,
) => string | undefined = messageLimitRefusal;
