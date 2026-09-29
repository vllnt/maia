import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  executionCatalogGetParametersEffectSchema,
  executionCatalogGetResultEffectSchema,
  executionInstanceEffectSchema,
  executionProfileEffectSchema,
  executionProviderDescriptorEffectSchema,
  placementPolicyEffectSchema,
  workspaceExecutionBindingEffectSchema,
  workspaceExecutionConfigureParametersEffectSchema,
  workspaceExecutionConfigureResultEffectSchema,
  workspaceExecutionResolutionEffectSchema,
  workspaceExecutionSelectionEffectSchema,
  workspaceExecutionShowParametersEffectSchema,
  workspaceExecutionShowResultEffectSchema,
} from "./effect-schema.js";
import type { ExecutionFileReadResult } from "./file-operation-contract.js";
import type { ExecutionCommandRunResult } from "./operation-contract.js";
import type {
  ExecutionPlacementCreateResult,
  ExecutionPlacementShowResult,
} from "./placement-contract.js";

export const executionProviderDescriptorSchema = makeEffectRuntimeSchema(
  executionProviderDescriptorEffectSchema,
);
export type ExecutionProviderDescriptor = InferRuntimeSchema<
  typeof executionProviderDescriptorSchema
>;

export const executionProfileSchema = makeEffectRuntimeSchema(
  executionProfileEffectSchema,
);
export type ExecutionProfile = InferRuntimeSchema<
  typeof executionProfileSchema
>;

export const placementPolicySchema = makeEffectRuntimeSchema(
  placementPolicyEffectSchema,
);
export type PlacementPolicy = InferRuntimeSchema<typeof placementPolicySchema>;

export const workspaceExecutionSelectionSchema = makeEffectRuntimeSchema(
  workspaceExecutionSelectionEffectSchema,
);
export type WorkspaceExecutionSelection = InferRuntimeSchema<
  typeof workspaceExecutionSelectionSchema
>;

export const workspaceExecutionBindingSchema = makeEffectRuntimeSchema(
  workspaceExecutionBindingEffectSchema,
);
export type WorkspaceExecutionBinding = InferRuntimeSchema<
  typeof workspaceExecutionBindingSchema
>;

export const workspaceExecutionResolutionSchema = makeEffectRuntimeSchema(
  workspaceExecutionResolutionEffectSchema,
);
export type WorkspaceExecutionResolution = InferRuntimeSchema<
  typeof workspaceExecutionResolutionSchema
>;

export const executionCatalogGetParametersSchema = makeEffectRuntimeSchema(
  executionCatalogGetParametersEffectSchema,
);
export type ExecutionCatalogGetParameters = InferRuntimeSchema<
  typeof executionCatalogGetParametersSchema
>;

export const executionCatalogGetResultSchema = makeEffectRuntimeSchema(
  executionCatalogGetResultEffectSchema,
);
export type ExecutionCatalogGetResult = InferRuntimeSchema<
  typeof executionCatalogGetResultSchema
>;

export const executionInstanceSchema = makeEffectRuntimeSchema(
  executionInstanceEffectSchema,
);
export type ExecutionInstance = InferRuntimeSchema<
  typeof executionInstanceSchema
>;

export const workspaceExecutionShowParametersSchema = makeEffectRuntimeSchema(
  workspaceExecutionShowParametersEffectSchema,
);
export type WorkspaceExecutionShowParameters = InferRuntimeSchema<
  typeof workspaceExecutionShowParametersSchema
>;

export const workspaceExecutionShowResultSchema = makeEffectRuntimeSchema(
  workspaceExecutionShowResultEffectSchema,
);
export type WorkspaceExecutionShowResult = InferRuntimeSchema<
  typeof workspaceExecutionShowResultSchema
>;

export const workspaceExecutionConfigureParametersSchema =
  makeEffectRuntimeSchema(workspaceExecutionConfigureParametersEffectSchema);
export type WorkspaceExecutionConfigureParameters = InferRuntimeSchema<
  typeof workspaceExecutionConfigureParametersSchema
>;

export const workspaceExecutionConfigureResultSchema = makeEffectRuntimeSchema(
  workspaceExecutionConfigureResultEffectSchema,
);
export type WorkspaceExecutionConfigureResult = InferRuntimeSchema<
  typeof workspaceExecutionConfigureResultSchema
>;

export type ExecutionResult =
  | ExecutionCatalogGetResult
  | ExecutionCommandRunResult
  | ExecutionFileReadResult
  | ExecutionPlacementCreateResult
  | ExecutionPlacementShowResult
  | WorkspaceExecutionConfigureResult
  | WorkspaceExecutionShowResult;

export {
  EXECUTION_SCHEMA_VERSION,
  LOCAL_DEFAULT_POLICY_ID,
  LOCAL_HOST_PROFILE_ID,
  LOCAL_HOST_PROVIDER_ID,
} from "./version.js";
