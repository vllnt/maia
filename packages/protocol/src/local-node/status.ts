import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  localNodeLifecycleEffectSchema,
  localNodeOperationErrorCodeEffectSchema,
  localNodeShutdownResultEffectSchema,
  localNodeStatusResultEffectSchema,
} from "./effect-schema.js";

/**
 * The Node's lifecycle and the results of its status and shutdown requests,
 * with the error codes its operations return.
 */
export const localNodeLifecycleSchema = makeEffectRuntimeSchema(
  localNodeLifecycleEffectSchema,
);
export type LocalNodeLifecycle = InferRuntimeSchema<
  typeof localNodeLifecycleSchema
>;

export const localNodeOperationErrorCodeSchema = makeEffectRuntimeSchema(
  localNodeOperationErrorCodeEffectSchema,
);
export type LocalNodeOperationErrorCode = InferRuntimeSchema<
  typeof localNodeOperationErrorCodeSchema
>;

export const localNodeStatusResultSchema = makeEffectRuntimeSchema(
  localNodeStatusResultEffectSchema,
);
export type LocalNodeStatusResult = InferRuntimeSchema<
  typeof localNodeStatusResultSchema
>;

export const localNodeShutdownResultSchema = makeEffectRuntimeSchema(
  localNodeShutdownResultEffectSchema,
);
export type LocalNodeShutdownResult = InferRuntimeSchema<
  typeof localNodeShutdownResultSchema
>;
