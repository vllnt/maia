import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  connectionGrantEffectSchema,
  connectionGrantListParametersEffectSchema,
  connectionGrantListResultEffectSchema,
  connectionGrantSetConfirmParametersEffectSchema,
  connectionGrantSetConfirmResultEffectSchema,
  connectionGrantSetPreviewParametersEffectSchema,
  connectionGrantSetPreviewResultEffectSchema,
  connectionPoolEffectSchema,
  connectionPoolListParametersEffectSchema,
  connectionPoolListResultEffectSchema,
  connectionPoolSetConfirmParametersEffectSchema,
  connectionPoolSetConfirmResultEffectSchema,
  connectionPoolSetPreviewParametersEffectSchema,
  connectionPoolSetPreviewResultEffectSchema,
  connectionScopeEffectSchema,
  MAX_CONNECTION_POOL_MEMBERS as maximumPoolMembers,
} from "./effect-schema.js";

export const connectionScopeSchema = makeEffectRuntimeSchema(
  connectionScopeEffectSchema,
);
export type ConnectionScope = InferRuntimeSchema<typeof connectionScopeSchema>;
export const connectionGrantSchema = makeEffectRuntimeSchema(
  connectionGrantEffectSchema,
);
export type ConnectionGrant = InferRuntimeSchema<typeof connectionGrantSchema>;
export const connectionPoolSchema = makeEffectRuntimeSchema(
  connectionPoolEffectSchema,
);
export type ConnectionPool = InferRuntimeSchema<typeof connectionPoolSchema>;
export const connectionGrantListParametersSchema = makeEffectRuntimeSchema(
  connectionGrantListParametersEffectSchema,
);
export type ConnectionGrantListParameters = InferRuntimeSchema<
  typeof connectionGrantListParametersSchema
>;
export const connectionGrantListResultSchema = makeEffectRuntimeSchema(
  connectionGrantListResultEffectSchema,
);
export type ConnectionGrantListResult = InferRuntimeSchema<
  typeof connectionGrantListResultSchema
>;
export const connectionGrantSetPreviewParametersSchema =
  makeEffectRuntimeSchema(connectionGrantSetPreviewParametersEffectSchema);
export type ConnectionGrantSetPreviewParameters = InferRuntimeSchema<
  typeof connectionGrantSetPreviewParametersSchema
>;
export const connectionGrantSetPreviewResultSchema = makeEffectRuntimeSchema(
  connectionGrantSetPreviewResultEffectSchema,
);
export type ConnectionGrantSetPreviewResult = InferRuntimeSchema<
  typeof connectionGrantSetPreviewResultSchema
>;
export const connectionGrantSetConfirmParametersSchema =
  makeEffectRuntimeSchema(connectionGrantSetConfirmParametersEffectSchema);
export type ConnectionGrantSetConfirmParameters = InferRuntimeSchema<
  typeof connectionGrantSetConfirmParametersSchema
>;
export const connectionGrantSetConfirmResultSchema = makeEffectRuntimeSchema(
  connectionGrantSetConfirmResultEffectSchema,
);
export type ConnectionGrantSetConfirmResult = InferRuntimeSchema<
  typeof connectionGrantSetConfirmResultSchema
>;
export const connectionPoolListParametersSchema = makeEffectRuntimeSchema(
  connectionPoolListParametersEffectSchema,
);
export type ConnectionPoolListParameters = InferRuntimeSchema<
  typeof connectionPoolListParametersSchema
>;
export const connectionPoolListResultSchema = makeEffectRuntimeSchema(
  connectionPoolListResultEffectSchema,
);
export type ConnectionPoolListResult = InferRuntimeSchema<
  typeof connectionPoolListResultSchema
>;
export const connectionPoolSetPreviewParametersSchema = makeEffectRuntimeSchema(
  connectionPoolSetPreviewParametersEffectSchema,
);
export type ConnectionPoolSetPreviewParameters = InferRuntimeSchema<
  typeof connectionPoolSetPreviewParametersSchema
>;
export const connectionPoolSetPreviewResultSchema = makeEffectRuntimeSchema(
  connectionPoolSetPreviewResultEffectSchema,
);
export type ConnectionPoolSetPreviewResult = InferRuntimeSchema<
  typeof connectionPoolSetPreviewResultSchema
>;
export const connectionPoolSetConfirmParametersSchema = makeEffectRuntimeSchema(
  connectionPoolSetConfirmParametersEffectSchema,
);
export type ConnectionPoolSetConfirmParameters = InferRuntimeSchema<
  typeof connectionPoolSetConfirmParametersSchema
>;
export const connectionPoolSetConfirmResultSchema = makeEffectRuntimeSchema(
  connectionPoolSetConfirmResultEffectSchema,
);
export type ConnectionPoolSetConfirmResult = InferRuntimeSchema<
  typeof connectionPoolSetConfirmResultSchema
>;
// Keep public declarations independent of the private Effect schema module.
export const MAX_CONNECTION_POOL_MEMBERS: number = maximumPoolMembers;
