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

const make = makeEffectRuntimeSchema;
const named = namedRuntimeSchema;

export const boardTaskAssignParametersSchema = make(
  boardTaskAssignParametersEffectSchema,
);
export type BoardTaskAssignParameters = InferRuntimeSchema<
  typeof boardTaskAssignParametersSchema
>;
export type BoardTaskAssignResult = BoardTaskChange<"board.task.assign">;
export const boardTaskAssignResultSchema = named<BoardTaskAssignResult>()(
  make(boardTaskAssignResultEffectSchema),
);
export const boardTaskPromoteParametersSchema = make(
  boardTaskPromoteParametersEffectSchema,
);
export type BoardTaskPromoteParameters = InferRuntimeSchema<
  typeof boardTaskPromoteParametersSchema
>;
export type BoardTaskPromoteResult = BoardTaskChange<"board.task.promote">;
export const boardTaskPromoteResultSchema = named<BoardTaskPromoteResult>()(
  make(boardTaskPromoteResultEffectSchema),
);
export const boardTaskNeedsReplaceParametersSchema = make(
  boardTaskNeedsReplaceParametersEffectSchema,
);
export type BoardTaskNeedsReplaceParameters = InferRuntimeSchema<
  typeof boardTaskNeedsReplaceParametersSchema
>;
export type BoardTaskNeedsReplaceResult =
  BoardTaskChange<"board.task.needs.replace">;
export const boardTaskNeedsReplaceResultSchema =
  named<BoardTaskNeedsReplaceResult>()(
    make(boardTaskNeedsReplaceResultEffectSchema),
  );
export const boardTaskDelegatePreviewParametersSchema = make(
  boardTaskDelegatePreviewParametersEffectSchema,
);
export type BoardTaskDelegatePreviewParameters = InferRuntimeSchema<
  typeof boardTaskDelegatePreviewParametersSchema
>;
export const boardTaskDelegateConfirmParametersSchema = make(
  boardTaskDelegateConfirmParametersEffectSchema,
);
export type BoardTaskDelegateConfirmParameters = InferRuntimeSchema<
  typeof boardTaskDelegateConfirmParametersSchema
>;
export const boardTaskDelegatePreviewResultSchema = make(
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
  named<BoardTaskDelegateConfirmResult>()(
    make(boardTaskDelegateConfirmResultEffectSchema),
  );
