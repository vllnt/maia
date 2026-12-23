import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  BOARD_AGGREGATE_TYPE as boardAggregateType,
  boardPlanRefusal as planRefusal,
  boardPlanTaskEffectSchema,
  boardTaskPlanParametersEffectSchema,
  boardTaskPlanResultEffectSchema,
  MAX_BOARD_PLAN_JSON_BYTES as maximumPlanJsonBytes,
  MAX_BOARD_PLAN_TASKS as maximumPlanTasks,
  MAX_BOARD_PLAN_TEXT_BYTES as maximumPlanTextBytes,
} from "./effect-schema.js";

export const boardPlanTaskSchema = makeEffectRuntimeSchema(
  boardPlanTaskEffectSchema,
);
export type BoardPlanTask = InferRuntimeSchema<typeof boardPlanTaskSchema>;
export const boardTaskPlanParametersSchema = makeEffectRuntimeSchema(
  boardTaskPlanParametersEffectSchema,
);
export type BoardTaskPlanParameters = InferRuntimeSchema<
  typeof boardTaskPlanParametersSchema
>;
export const boardTaskPlanResultSchema = makeEffectRuntimeSchema(
  boardTaskPlanResultEffectSchema,
);
export type BoardTaskPlanResult = InferRuntimeSchema<
  typeof boardTaskPlanResultSchema
>;
export const BOARD_AGGREGATE_TYPE: "board" = boardAggregateType;
export const MAX_BOARD_PLAN_JSON_BYTES: number = maximumPlanJsonBytes;
export const MAX_BOARD_PLAN_TASKS: number = maximumPlanTasks;
export const MAX_BOARD_PLAN_TEXT_BYTES: number = maximumPlanTextBytes;
export const boardPlanRefusal: (
  tasks: readonly Pick<BoardPlanTask, "key" | "needs">[],
) => string | undefined = planRefusal;
