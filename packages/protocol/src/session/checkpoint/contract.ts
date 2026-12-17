import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  MAX_REWIND_PREVIEW_FILES as maximumRewindPreviewFiles,
  SESSION_CHECKPOINTS_KEPT as checkpointsKept,
  sessionCheckpointListParametersEffectSchema,
  sessionCheckpointListResultEffectSchema,
  sessionCheckpointRewindConfirmParametersEffectSchema,
  sessionCheckpointRewindConfirmResultEffectSchema,
  sessionCheckpointRewindPreviewParametersEffectSchema,
  sessionCheckpointRewindPreviewResultEffectSchema,
} from "./effect-schema.js";

export const SESSION_CHECKPOINTS_KEPT: number = checkpointsKept;
export const MAX_REWIND_PREVIEW_FILES: number = maximumRewindPreviewFiles;

export const sessionCheckpointListParametersSchema = makeEffectRuntimeSchema(
  sessionCheckpointListParametersEffectSchema,
);
export type SessionCheckpointListParameters = InferRuntimeSchema<
  typeof sessionCheckpointListParametersSchema
>;

export const sessionCheckpointListResultSchema = makeEffectRuntimeSchema(
  sessionCheckpointListResultEffectSchema,
);
export type SessionCheckpointListResult = InferRuntimeSchema<
  typeof sessionCheckpointListResultSchema
>;

export const sessionCheckpointRewindPreviewParametersSchema =
  makeEffectRuntimeSchema(sessionCheckpointRewindPreviewParametersEffectSchema);
export type SessionCheckpointRewindPreviewParameters = InferRuntimeSchema<
  typeof sessionCheckpointRewindPreviewParametersSchema
>;

export const sessionCheckpointRewindPreviewResultSchema =
  makeEffectRuntimeSchema(sessionCheckpointRewindPreviewResultEffectSchema);
export type SessionCheckpointRewindPreviewResult = InferRuntimeSchema<
  typeof sessionCheckpointRewindPreviewResultSchema
>;

export const sessionCheckpointRewindConfirmParametersSchema =
  makeEffectRuntimeSchema(sessionCheckpointRewindConfirmParametersEffectSchema);
export type SessionCheckpointRewindConfirmParameters = InferRuntimeSchema<
  typeof sessionCheckpointRewindConfirmParametersSchema
>;

export const sessionCheckpointRewindConfirmResultSchema =
  makeEffectRuntimeSchema(sessionCheckpointRewindConfirmResultEffectSchema);
export type SessionCheckpointRewindConfirmResult = InferRuntimeSchema<
  typeof sessionCheckpointRewindConfirmResultSchema
>;

/** The checkpoint requests a Node answers. */
export type SessionCheckpointRequestPayload =
  | {
      readonly method: "session.checkpoint.list";
      readonly parameters: SessionCheckpointListParameters;
    }
  | {
      readonly method: "session.checkpoint.rewind.confirm";
      readonly parameters: SessionCheckpointRewindConfirmParameters;
    }
  | {
      readonly method: "session.checkpoint.rewind.preview";
      readonly parameters: SessionCheckpointRewindPreviewParameters;
    };
