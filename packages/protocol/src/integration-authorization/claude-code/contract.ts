import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";
import {
  claudeCodeIntegrationAuthorizationEffectSchema,
  claudeCodeIntegrationAuthorizationStatusItemEffectSchema,
  integrationApplyClaudeCodeParametersEffectSchema,
  integrationApplyClaudeCodeResultEffectSchema,
  integrationPlanClaudeCodeParametersEffectSchema,
  integrationPlanClaudeCodeResultEffectSchema,
  integrationRemoveClaudeCodeParametersEffectSchema,
  integrationRemoveClaudeCodeResultEffectSchema,
  integrationStatusClaudeCodeParametersEffectSchema,
  integrationStatusClaudeCodeResultEffectSchema,
} from "../effect-schema.js";

export const claudeCodeIntegrationAuthorizationSchema = makeEffectRuntimeSchema(
  claudeCodeIntegrationAuthorizationEffectSchema,
);

export type ClaudeCodeIntegrationAuthorization = InferRuntimeSchema<
  typeof claudeCodeIntegrationAuthorizationSchema
>;

export const claudeCodeIntegrationAuthorizationStatusItemSchema =
  makeEffectRuntimeSchema(
    claudeCodeIntegrationAuthorizationStatusItemEffectSchema,
  );

export type ClaudeCodeIntegrationAuthorizationStatusItem = InferRuntimeSchema<
  typeof claudeCodeIntegrationAuthorizationStatusItemSchema
>;

export const integrationPlanClaudeCodeParametersSchema =
  makeEffectRuntimeSchema(integrationPlanClaudeCodeParametersEffectSchema);

export type IntegrationPlanClaudeCodeParameters = InferRuntimeSchema<
  typeof integrationPlanClaudeCodeParametersSchema
>;

export const integrationApplyClaudeCodeParametersSchema =
  makeEffectRuntimeSchema(integrationApplyClaudeCodeParametersEffectSchema);

export type IntegrationApplyClaudeCodeParameters = InferRuntimeSchema<
  typeof integrationApplyClaudeCodeParametersSchema
>;

export const integrationStatusClaudeCodeParametersSchema =
  makeEffectRuntimeSchema(integrationStatusClaudeCodeParametersEffectSchema);

export type IntegrationStatusClaudeCodeParameters = InferRuntimeSchema<
  typeof integrationStatusClaudeCodeParametersSchema
>;

export const integrationRemoveClaudeCodeParametersSchema =
  makeEffectRuntimeSchema(integrationRemoveClaudeCodeParametersEffectSchema);

export type IntegrationRemoveClaudeCodeParameters = InferRuntimeSchema<
  typeof integrationRemoveClaudeCodeParametersSchema
>;

export const integrationPlanClaudeCodeResultSchema = makeEffectRuntimeSchema(
  integrationPlanClaudeCodeResultEffectSchema,
);

export type IntegrationPlanClaudeCodeResult = InferRuntimeSchema<
  typeof integrationPlanClaudeCodeResultSchema
>;

export const integrationApplyClaudeCodeResultSchema = makeEffectRuntimeSchema(
  integrationApplyClaudeCodeResultEffectSchema,
);

export type IntegrationApplyClaudeCodeResult = InferRuntimeSchema<
  typeof integrationApplyClaudeCodeResultSchema
>;

export const integrationStatusClaudeCodeResultSchema = makeEffectRuntimeSchema(
  integrationStatusClaudeCodeResultEffectSchema,
);

export type IntegrationStatusClaudeCodeResult = InferRuntimeSchema<
  typeof integrationStatusClaudeCodeResultSchema
>;

export const integrationRemoveClaudeCodeResultSchema = makeEffectRuntimeSchema(
  integrationRemoveClaudeCodeResultEffectSchema,
);

export type IntegrationRemoveClaudeCodeResult = InferRuntimeSchema<
  typeof integrationRemoveClaudeCodeResultSchema
>;
