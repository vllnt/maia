import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  sessionCommandConfirmParametersEffectSchema,
  sessionCommandConfirmResultEffectSchema,
  sessionCommandEffectSchema,
  sessionCommandListParametersEffectSchema,
  sessionCommandListResultEffectSchema,
  sessionCommandPreviewParametersEffectSchema,
  sessionCommandPreviewResultEffectSchema,
  sessionCommandSendParametersEffectSchema,
  sessionCommandSendResultEffectSchema,
} from "./effect-schema.js";

export const sessionCommandSchema = makeEffectRuntimeSchema(
  sessionCommandEffectSchema,
);
export type SessionCommand = InferRuntimeSchema<typeof sessionCommandSchema>;

export const sessionCommandListParametersSchema = makeEffectRuntimeSchema(
  sessionCommandListParametersEffectSchema,
);
export type SessionCommandListParameters = InferRuntimeSchema<
  typeof sessionCommandListParametersSchema
>;
export const sessionCommandListResultSchema = makeEffectRuntimeSchema(
  sessionCommandListResultEffectSchema,
);
export type SessionCommandListResult = InferRuntimeSchema<
  typeof sessionCommandListResultSchema
>;

export const sessionCommandSendParametersSchema = makeEffectRuntimeSchema(
  sessionCommandSendParametersEffectSchema,
);
export type SessionCommandSendParameters = InferRuntimeSchema<
  typeof sessionCommandSendParametersSchema
>;
export const sessionCommandSendResultSchema = makeEffectRuntimeSchema(
  sessionCommandSendResultEffectSchema,
);
export type SessionCommandSendResult = InferRuntimeSchema<
  typeof sessionCommandSendResultSchema
>;

export const sessionCommandPreviewParametersSchema = makeEffectRuntimeSchema(
  sessionCommandPreviewParametersEffectSchema,
);
export type SessionCommandPreviewParameters = InferRuntimeSchema<
  typeof sessionCommandPreviewParametersSchema
>;
export const sessionCommandPreviewResultSchema = makeEffectRuntimeSchema(
  sessionCommandPreviewResultEffectSchema,
);
export type SessionCommandPreviewResult = InferRuntimeSchema<
  typeof sessionCommandPreviewResultSchema
>;

export const sessionCommandConfirmParametersSchema = makeEffectRuntimeSchema(
  sessionCommandConfirmParametersEffectSchema,
);
export type SessionCommandConfirmParameters = InferRuntimeSchema<
  typeof sessionCommandConfirmParametersSchema
>;
export const sessionCommandConfirmResultSchema = makeEffectRuntimeSchema(
  sessionCommandConfirmResultEffectSchema,
);
export type SessionCommandConfirmResult = InferRuntimeSchema<
  typeof sessionCommandConfirmResultSchema
>;
