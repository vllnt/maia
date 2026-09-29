import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  executionFileReadOperationEffectSchema,
  executionFileReadParametersEffectSchema,
  executionFileReadResultEffectSchema,
} from "./file-operation-effect-schema.js";

export const executionFileReadOperationSchema = makeEffectRuntimeSchema(
  executionFileReadOperationEffectSchema,
);
export type ExecutionFileReadOperation = InferRuntimeSchema<
  typeof executionFileReadOperationSchema
>;

export const executionFileReadParametersSchema = makeEffectRuntimeSchema(
  executionFileReadParametersEffectSchema,
);
export type ExecutionFileReadParameters = InferRuntimeSchema<
  typeof executionFileReadParametersSchema
>;

export const executionFileReadResultSchema = makeEffectRuntimeSchema(
  executionFileReadResultEffectSchema,
);
export type ExecutionFileReadResult = InferRuntimeSchema<
  typeof executionFileReadResultSchema
>;

export {
  MAX_EXECUTION_FILE_PATH_SEGMENTS,
  MAX_EXECUTION_FILE_READ_BYTES,
  MAX_EXECUTION_FILE_RELATIVE_PATH_BYTES,
} from "./file-operation-version.js";
export { EXECUTION_SCHEMA_VERSION } from "./version.js";
