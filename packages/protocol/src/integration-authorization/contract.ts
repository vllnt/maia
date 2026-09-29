import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  claudeCodeIntegrationAuthorizationEffectSchema,
  claudeCodeIntegrationAuthorizationStatusItemEffectSchema,
  integrationApplyClaudeCodeParametersEffectSchema,
  integrationApplyClaudeCodeResultEffectSchema,
  integrationApplyCodexParametersEffectSchema,
  integrationApplyCodexResultEffectSchema,
  integrationApplyPiRpcParametersEffectSchema,
  integrationApplyPiRpcResultEffectSchema,
  integrationAuthorizationEffectSchema,
  integrationAuthorizationStatusItemEffectSchema,
  integrationPlanClaudeCodeParametersEffectSchema,
  integrationPlanClaudeCodeResultEffectSchema,
  integrationPlanCodexParametersEffectSchema,
  integrationPlanCodexResultEffectSchema,
  integrationPlanPiRpcParametersEffectSchema,
  integrationPlanPiRpcResultEffectSchema,
  integrationRemoveClaudeCodeParametersEffectSchema,
  integrationRemoveClaudeCodeResultEffectSchema,
  integrationRemoveCodexParametersEffectSchema,
  integrationRemoveCodexResultEffectSchema,
  integrationRemovePiRpcParametersEffectSchema,
  integrationRemovePiRpcResultEffectSchema,
  integrationStatusClaudeCodeParametersEffectSchema,
  integrationStatusClaudeCodeResultEffectSchema,
  integrationStatusCodexParametersEffectSchema,
  integrationStatusCodexResultEffectSchema,
  integrationStatusPiRpcParametersEffectSchema,
  integrationStatusPiRpcResultEffectSchema,
  piRpcIntegrationAuthorizationEffectSchema,
  piRpcIntegrationAuthorizationStatusItemEffectSchema,
} from "./effect-schema.js";

export const integrationAuthorizationSchema = makeEffectRuntimeSchema(
  integrationAuthorizationEffectSchema,
);
export type IntegrationAuthorization = InferRuntimeSchema<
  typeof integrationAuthorizationSchema
>;

export const integrationAuthorizationStatusItemSchema = makeEffectRuntimeSchema(
  integrationAuthorizationStatusItemEffectSchema,
);
export type IntegrationAuthorizationStatusItem = InferRuntimeSchema<
  typeof integrationAuthorizationStatusItemSchema
>;

export const piRpcIntegrationAuthorizationSchema = makeEffectRuntimeSchema(
  piRpcIntegrationAuthorizationEffectSchema,
);
export type PiRpcIntegrationAuthorization = InferRuntimeSchema<
  typeof piRpcIntegrationAuthorizationSchema
>;

export const piRpcIntegrationAuthorizationStatusItemSchema =
  makeEffectRuntimeSchema(piRpcIntegrationAuthorizationStatusItemEffectSchema);
export type PiRpcIntegrationAuthorizationStatusItem = InferRuntimeSchema<
  typeof piRpcIntegrationAuthorizationStatusItemSchema
>;

export const integrationPlanCodexParametersSchema = makeEffectRuntimeSchema(
  integrationPlanCodexParametersEffectSchema,
);
export type IntegrationPlanCodexParameters = InferRuntimeSchema<
  typeof integrationPlanCodexParametersSchema
>;

export const integrationApplyCodexParametersSchema = makeEffectRuntimeSchema(
  integrationApplyCodexParametersEffectSchema,
);
export type IntegrationApplyCodexParameters = InferRuntimeSchema<
  typeof integrationApplyCodexParametersSchema
>;

export const integrationStatusCodexParametersSchema = makeEffectRuntimeSchema(
  integrationStatusCodexParametersEffectSchema,
);
export type IntegrationStatusCodexParameters = InferRuntimeSchema<
  typeof integrationStatusCodexParametersSchema
>;

export const integrationRemoveCodexParametersSchema = makeEffectRuntimeSchema(
  integrationRemoveCodexParametersEffectSchema,
);
export type IntegrationRemoveCodexParameters = InferRuntimeSchema<
  typeof integrationRemoveCodexParametersSchema
>;

export const integrationPlanPiRpcParametersSchema = makeEffectRuntimeSchema(
  integrationPlanPiRpcParametersEffectSchema,
);
export type IntegrationPlanPiRpcParameters = InferRuntimeSchema<
  typeof integrationPlanPiRpcParametersSchema
>;

export const integrationApplyPiRpcParametersSchema = makeEffectRuntimeSchema(
  integrationApplyPiRpcParametersEffectSchema,
);
export type IntegrationApplyPiRpcParameters = InferRuntimeSchema<
  typeof integrationApplyPiRpcParametersSchema
>;

export const integrationStatusPiRpcParametersSchema = makeEffectRuntimeSchema(
  integrationStatusPiRpcParametersEffectSchema,
);
export type IntegrationStatusPiRpcParameters = InferRuntimeSchema<
  typeof integrationStatusPiRpcParametersSchema
>;

export const integrationRemovePiRpcParametersSchema = makeEffectRuntimeSchema(
  integrationRemovePiRpcParametersEffectSchema,
);
export type IntegrationRemovePiRpcParameters = InferRuntimeSchema<
  typeof integrationRemovePiRpcParametersSchema
>;

export const integrationPlanCodexResultSchema = makeEffectRuntimeSchema(
  integrationPlanCodexResultEffectSchema,
);
export type IntegrationPlanCodexResult = InferRuntimeSchema<
  typeof integrationPlanCodexResultSchema
>;

export const integrationApplyCodexResultSchema = makeEffectRuntimeSchema(
  integrationApplyCodexResultEffectSchema,
);
export type IntegrationApplyCodexResult = InferRuntimeSchema<
  typeof integrationApplyCodexResultSchema
>;

export const integrationStatusCodexResultSchema = makeEffectRuntimeSchema(
  integrationStatusCodexResultEffectSchema,
);
export type IntegrationStatusCodexResult = InferRuntimeSchema<
  typeof integrationStatusCodexResultSchema
>;

export const integrationRemoveCodexResultSchema = makeEffectRuntimeSchema(
  integrationRemoveCodexResultEffectSchema,
);
export type IntegrationRemoveCodexResult = InferRuntimeSchema<
  typeof integrationRemoveCodexResultSchema
>;

export const integrationPlanPiRpcResultSchema = makeEffectRuntimeSchema(
  integrationPlanPiRpcResultEffectSchema,
);
export type IntegrationPlanPiRpcResult = InferRuntimeSchema<
  typeof integrationPlanPiRpcResultSchema
>;

export const integrationApplyPiRpcResultSchema = makeEffectRuntimeSchema(
  integrationApplyPiRpcResultEffectSchema,
);
export type IntegrationApplyPiRpcResult = InferRuntimeSchema<
  typeof integrationApplyPiRpcResultSchema
>;

export const integrationStatusPiRpcResultSchema = makeEffectRuntimeSchema(
  integrationStatusPiRpcResultEffectSchema,
);
export type IntegrationStatusPiRpcResult = InferRuntimeSchema<
  typeof integrationStatusPiRpcResultSchema
>;

export const integrationRemovePiRpcResultSchema = makeEffectRuntimeSchema(
  integrationRemovePiRpcResultEffectSchema,
);
export type IntegrationRemovePiRpcResult = InferRuntimeSchema<
  typeof integrationRemovePiRpcResultSchema
>;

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

export type IntegrationAuthorizationResult =
  | IntegrationApplyClaudeCodeResult
  | IntegrationApplyCodexResult
  | IntegrationApplyPiRpcResult
  | IntegrationPlanClaudeCodeResult
  | IntegrationPlanCodexResult
  | IntegrationPlanPiRpcResult
  | IntegrationRemoveClaudeCodeResult
  | IntegrationRemoveCodexResult
  | IntegrationRemovePiRpcResult
  | IntegrationStatusClaudeCodeResult
  | IntegrationStatusCodexResult
  | IntegrationStatusPiRpcResult;

export { type CommandReceipt } from "../command-receipt/contract.js";
export {
  MAX_INTEGRATION_AUTHORIZATION_PLAN_BYTES,
  MAX_INTEGRATION_AUTHORIZATION_STATUS_RESULT_BYTES,
  MAX_INTEGRATION_AUTHORIZATION_UNSETTLED_PERMITS,
  MAX_PI_RPC_PACKAGE_CLOSURE_ENTRIES,
} from "./policy.js";
export { INTEGRATION_AUTHORIZATION_SCHEMA_VERSION } from "./version.js";
