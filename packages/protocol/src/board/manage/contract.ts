import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";
import { namedRuntimeSchema } from "../../runtime-schema/index.js";
import type { BoardTaskChange } from "../task/index.js";

import {
  boardTaskAssignParametersEffectSchema,
  boardTaskAssignResultEffectSchema,
  boardTaskDelegateConfirmParametersEffectSchema,
  boardTaskDelegateConfirmResultEffectSchema,
  boardTaskDelegatePreviewParametersEffectSchema,
  boardTaskDelegatePreviewResultEffectSchema,
  boardTaskNeedsReplaceParametersEffectSchema,
  boardTaskNeedsReplaceResultEffectSchema,
  boardTaskPromoteParametersEffectSchema,
  boardTaskPromoteResultEffectSchema,
} from "./effect-schema.js";

export const boardTaskAssignParametersSchema = makeEffectRuntimeSchema(
  boardTaskAssignParametersEffectSchema,
);
export type BoardTaskAssignParameters = InferRuntimeSchema<
  typeof boardTaskAssignParametersSchema
>;
export type BoardTaskAssignResult = BoardTaskChange<"board.task.assign">;
export const boardTaskAssignResultSchema =
  namedRuntimeSchema<BoardTaskAssignResult>()(
    makeEffectRuntimeSchema(boardTaskAssignResultEffectSchema),
  );
export const boardTaskPromoteParametersSchema = makeEffectRuntimeSchema(
  boardTaskPromoteParametersEffectSchema,
);
export type BoardTaskPromoteParameters = InferRuntimeSchema<
  typeof boardTaskPromoteParametersSchema
>;
export type BoardTaskPromoteResult = BoardTaskChange<"board.task.promote">;
export const boardTaskPromoteResultSchema =
  namedRuntimeSchema<BoardTaskPromoteResult>()(
    makeEffectRuntimeSchema(boardTaskPromoteResultEffectSchema),
  );
export const boardTaskNeedsReplaceParametersSchema = makeEffectRuntimeSchema(
  boardTaskNeedsReplaceParametersEffectSchema,
);
export type BoardTaskNeedsReplaceParameters = InferRuntimeSchema<
  typeof boardTaskNeedsReplaceParametersSchema
>;
export type BoardTaskNeedsReplaceResult =
  BoardTaskChange<"board.task.needs.replace">;
export const boardTaskNeedsReplaceResultSchema =
  namedRuntimeSchema<BoardTaskNeedsReplaceResult>()(
    makeEffectRuntimeSchema(boardTaskNeedsReplaceResultEffectSchema),
  );
export const boardTaskDelegatePreviewParametersSchema = makeEffectRuntimeSchema(
  boardTaskDelegatePreviewParametersEffectSchema,
);
export type BoardTaskDelegatePreviewParameters = InferRuntimeSchema<
  typeof boardTaskDelegatePreviewParametersSchema
>;
export const boardTaskDelegateConfirmParametersSchema = makeEffectRuntimeSchema(
  boardTaskDelegateConfirmParametersEffectSchema,
);
export type BoardTaskDelegateConfirmParameters = InferRuntimeSchema<
  typeof boardTaskDelegateConfirmParametersSchema
>;
export const boardTaskDelegatePreviewResultSchema = makeEffectRuntimeSchema(
  boardTaskDelegatePreviewResultEffectSchema,
);
export type BoardTaskDelegatePreviewResult = InferRuntimeSchema<
  typeof boardTaskDelegatePreviewResultSchema
>;
export type BoardTaskDelegateConfirmResult =
  BoardTaskChange<"board.task.delegate.confirm"> & {
    readonly sessionId: string;
  };
export const boardTaskDelegateConfirmResultSchema =
  namedRuntimeSchema<BoardTaskDelegateConfirmResult>()(
    makeEffectRuntimeSchema(boardTaskDelegateConfirmResultEffectSchema),
  );
