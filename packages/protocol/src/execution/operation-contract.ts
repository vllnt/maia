import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  executionCommandOperationEffectSchema,
  executionCommandRunParametersEffectSchema,
  executionCommandRunResultEffectSchema,
} from "./operation-effect-schema.js";

export const executionCommandOperationSchema = makeEffectRuntimeSchema(
  executionCommandOperationEffectSchema,
);
export type ExecutionCommandOperation = InferRuntimeSchema<
  typeof executionCommandOperationSchema
>;

export const executionCommandRunParametersSchema = makeEffectRuntimeSchema(
  executionCommandRunParametersEffectSchema,
);
export type ExecutionCommandRunParameters = InferRuntimeSchema<
  typeof executionCommandRunParametersSchema
>;

export const executionCommandRunResultSchema = makeEffectRuntimeSchema(
  executionCommandRunResultEffectSchema,
);
export type ExecutionCommandRunResult = InferRuntimeSchema<
  typeof executionCommandRunResultSchema
>;

export { EXECUTION_SCHEMA_VERSION } from "./catalog/index.js";
export {
  MAX_EXECUTION_COMMAND_ARGUMENT_BYTES,
  MAX_EXECUTION_COMMAND_ARGUMENTS,
  MAX_EXECUTION_COMMAND_OUTPUT_BYTES,
  MAX_EXECUTION_COMMAND_PATH_BYTES,
  MAX_EXECUTION_COMMAND_TOTAL_ARGUMENT_BYTES,
} from "./operation-version.js";
