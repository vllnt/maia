import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import type {
  IntegrationApplyClaudeCodeResult,
  IntegrationPlanClaudeCodeResult,
  IntegrationRemoveClaudeCodeResult,
  IntegrationStatusClaudeCodeResult,
} from "./claude-code-contract.js";
import {
  integrationApplyCodexParametersEffectSchema,
  integrationApplyCodexResultEffectSchema,
  integrationAuthorizationEffectSchema,
  integrationAuthorizationStatusItemEffectSchema,
  integrationPlanCodexParametersEffectSchema,
  integrationPlanCodexResultEffectSchema,
  integrationRemoveCodexParametersEffectSchema,
  integrationRemoveCodexResultEffectSchema,
  integrationStatusCodexParametersEffectSchema,
  integrationStatusCodexResultEffectSchema,
} from "./effect-schema.js";
import type {
  IntegrationApplyPiRpcResult,
  IntegrationPlanPiRpcResult,
  IntegrationRemovePiRpcResult,
  IntegrationStatusPiRpcResult,
} from "./pi-rpc-contract.js";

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

export type { CommandReceipt } from "../command-receipt/index.js";
export {
  MAX_INTEGRATION_AUTHORIZATION_PLAN_BYTES,
  MAX_INTEGRATION_AUTHORIZATION_STATUS_RESULT_BYTES,
  MAX_INTEGRATION_AUTHORIZATION_UNSETTLED_PERMITS,
  MAX_PI_RPC_PACKAGE_CLOSURE_ENTRIES,
} from "./policy.js";
export { INTEGRATION_AUTHORIZATION_SCHEMA_VERSION } from "./version.js";
