import type { CommandReceipt } from "../../command-receipt/index.js";
import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";
import { namedRuntimeSchema } from "../../runtime-schema/index.js";

import {
  BOARD_TASK_AGGREGATE_TYPE as taskAggregateType,
  BOARD_TASK_PRIORITIES as priorities,
  BOARD_TASK_UPDATE_FIELDS as updateFields,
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
} from "./effect-schema.js";

export const boardClaimSchema = makeEffectRuntimeSchema(boardClaimEffectSchema);
export type BoardClaim = InferRuntimeSchema<typeof boardClaimSchema>;
export const boardHeldTaskSchema = makeEffectRuntimeSchema(
  boardHeldTaskEffectSchema,
);
export type BoardHeldTask = InferRuntimeSchema<typeof boardHeldTaskSchema>;
export const boardTaskSummarySchema = makeEffectRuntimeSchema(
  boardTaskSummaryEffectSchema,
);
export type BoardTaskSummary = InferRuntimeSchema<
  typeof boardTaskSummarySchema
>;
export const boardTaskSchema = makeEffectRuntimeSchema(boardTaskEffectSchema);
export type BoardTask = InferRuntimeSchema<typeof boardTaskSchema>;
export const boardTaskCreateParametersSchema = makeEffectRuntimeSchema(
  boardTaskCreateParametersEffectSchema,
);
export type BoardTaskCreateParameters = InferRuntimeSchema<
  typeof boardTaskCreateParametersSchema
>;
export const boardTaskClaimParametersSchema = makeEffectRuntimeSchema(
  boardTaskClaimParametersEffectSchema,
);
export type BoardTaskClaimParameters = InferRuntimeSchema<
  typeof boardTaskClaimParametersSchema
>;
export const boardTaskRenewParametersSchema = makeEffectRuntimeSchema(
  boardTaskRenewParametersEffectSchema,
);
export type BoardTaskRenewParameters = InferRuntimeSchema<
  typeof boardTaskRenewParametersSchema
>;
export const boardTaskReleaseParametersSchema = makeEffectRuntimeSchema(
  boardTaskReleaseParametersEffectSchema,
);
export type BoardTaskReleaseParameters = InferRuntimeSchema<
  typeof boardTaskReleaseParametersSchema
>;
export const boardTaskCompleteParametersSchema = makeEffectRuntimeSchema(
  boardTaskCompleteParametersEffectSchema,
);
export type BoardTaskCompleteParameters = InferRuntimeSchema<
  typeof boardTaskCompleteParametersSchema
>;
export const boardTaskFailParametersSchema = makeEffectRuntimeSchema(
  boardTaskFailParametersEffectSchema,
);
export type BoardTaskFailParameters = InferRuntimeSchema<
  typeof boardTaskFailParametersSchema
>;
export const boardTaskCancelParametersSchema = makeEffectRuntimeSchema(
  boardTaskCancelParametersEffectSchema,
);
export type BoardTaskCancelParameters = InferRuntimeSchema<
  typeof boardTaskCancelParametersSchema
>;
export const boardTaskReopenParametersSchema = makeEffectRuntimeSchema(
  boardTaskReopenParametersEffectSchema,
);
export type BoardTaskReopenParameters = InferRuntimeSchema<
  typeof boardTaskReopenParametersSchema
>;
export const boardTaskListParametersSchema = makeEffectRuntimeSchema(
  boardTaskListParametersEffectSchema,
);
export type BoardTaskListParameters = InferRuntimeSchema<
  typeof boardTaskListParametersSchema
>;
export const boardTaskShowParametersSchema = makeEffectRuntimeSchema(
  boardTaskShowParametersEffectSchema,
);
export type BoardTaskShowParameters = InferRuntimeSchema<
  typeof boardTaskShowParametersSchema
>;
/**
 * What a task change answers: its command, whether it ran now or replays,
 * its receipt and the task it changed. Each change's result names this
 * shape, so its declaration names `BoardTask` instead of expanding it again.
 */
export type BoardTaskChange<TMethod extends string> = {
  readonly commandId: string;
  readonly delivery: "duplicate" | "new";
  readonly method: TMethod;
  readonly receipt: CommandReceipt;
  readonly task: BoardTask;
};
export type BoardTaskCreateResult = BoardTaskChange<"board.task.create">;
export const boardTaskCreateResultSchema =
  namedRuntimeSchema<BoardTaskCreateResult>()(
    makeEffectRuntimeSchema(boardTaskCreateResultEffectSchema),
  );
export type BoardTaskClaimResult = BoardTaskChange<"board.task.claim"> & {
  readonly claimToken: string;
};
export const boardTaskClaimResultSchema =
  namedRuntimeSchema<BoardTaskClaimResult>()(
    makeEffectRuntimeSchema(boardTaskClaimResultEffectSchema),
  );
export type BoardTaskRenewResult = BoardTaskChange<"board.task.renew">;
export const boardTaskRenewResultSchema =
  namedRuntimeSchema<BoardTaskRenewResult>()(
    makeEffectRuntimeSchema(boardTaskRenewResultEffectSchema),
  );
export type BoardTaskReleaseResult = BoardTaskChange<"board.task.release">;
export const boardTaskReleaseResultSchema =
  namedRuntimeSchema<BoardTaskReleaseResult>()(
    makeEffectRuntimeSchema(boardTaskReleaseResultEffectSchema),
  );
export type BoardTaskCompleteResult = BoardTaskChange<"board.task.complete">;
export const boardTaskCompleteResultSchema =
  namedRuntimeSchema<BoardTaskCompleteResult>()(
    makeEffectRuntimeSchema(boardTaskCompleteResultEffectSchema),
  );
export type BoardTaskFailResult = BoardTaskChange<"board.task.fail">;
export const boardTaskFailResultSchema =
  namedRuntimeSchema<BoardTaskFailResult>()(
    makeEffectRuntimeSchema(boardTaskFailResultEffectSchema),
  );
export type BoardTaskCancelResult = BoardTaskChange<"board.task.cancel">;
export const boardTaskCancelResultSchema =
  namedRuntimeSchema<BoardTaskCancelResult>()(
    makeEffectRuntimeSchema(boardTaskCancelResultEffectSchema),
  );
export type BoardTaskReopenResult = BoardTaskChange<"board.task.reopen">;
export const boardTaskReopenResultSchema =
  namedRuntimeSchema<BoardTaskReopenResult>()(
    makeEffectRuntimeSchema(boardTaskReopenResultEffectSchema),
  );
export const boardTaskListResultSchema = makeEffectRuntimeSchema(
  boardTaskListResultEffectSchema,
);
export type BoardTaskListResult = InferRuntimeSchema<
  typeof boardTaskListResultSchema
>;
export const boardTaskShowResultSchema = makeEffectRuntimeSchema(
  boardTaskShowResultEffectSchema,
);
export type BoardTaskShowResult = InferRuntimeSchema<
  typeof boardTaskShowResultSchema
>;
export const boardTaskUpdateParametersSchema = makeEffectRuntimeSchema(
  boardTaskUpdateParametersEffectSchema,
);
export type BoardTaskUpdateParameters = InferRuntimeSchema<
  typeof boardTaskUpdateParametersSchema
>;
export type BoardTaskUpdateResult = BoardTaskChange<"board.task.update">;
export const boardTaskUpdateResultSchema =
  namedRuntimeSchema<BoardTaskUpdateResult>()(
    makeEffectRuntimeSchema(boardTaskUpdateResultEffectSchema),
  );
export type BoardTaskPriority = BoardTaskSummary["priority"];
export const boardTaskActivitySchema = makeEffectRuntimeSchema(
  boardTaskActivityEffectSchema,
);
export type BoardTaskActivity = InferRuntimeSchema<
  typeof boardTaskActivitySchema
>;
export const BOARD_TASK_AGGREGATE_TYPE: "board_task" = taskAggregateType;
/** A ready claim's order, first to last. */
export const BOARD_TASK_PRIORITIES: readonly [
  "urgent",
  "high",
  "normal",
  "low",
] = priorities;
/** What `board.task.update` may change, in the order its activity entry names them. */
export const BOARD_TASK_UPDATE_FIELDS: readonly [
  "labels",
  "path",
  "priority",
  "state",
  "text",
] = updateFields;
export const DEFAULT_BOARD_LEASE_SECONDS: number = defaultLeaseSeconds;
export const MIN_BOARD_LEASE_SECONDS: number = minimumLeaseSeconds;
export const MAX_BOARD_LEASE_SECONDS: number = maximumLeaseSeconds;
export const MAX_BOARD_HELD_TASKS: number = maximumHeldTasks;
export const MAX_BOARD_OUTCOME_BYTES: number = maximumOutcomeBytes;
export const MAX_BOARD_TASK_PAGE_SIZE: number = maximumTaskPageSize;
export const MAX_BOARD_TASK_TITLE_LENGTH: number = maximumTitleLength;
export const MAX_BOARD_THREAD_MESSAGES: number = maximumThreadMessages;
export const MAX_BOARD_TASK_NEEDS: number = maximumTaskNeeds;
