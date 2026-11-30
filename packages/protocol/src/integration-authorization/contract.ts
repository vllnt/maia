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
  integrationApplyMaiaAgentParametersEffectSchema,
  integrationApplyMaiaAgentResultEffectSchema,
  integrationAuthorizationEffectSchema,
  integrationAuthorizationStatusItemEffectSchema,
  integrationPlanCodexParametersEffectSchema,
  integrationPlanCodexResultEffectSchema,
  integrationPlanMaiaAgentParametersEffectSchema,
  integrationPlanMaiaAgentResultEffectSchema,
  integrationRemoveCodexParametersEffectSchema,
  integrationRemoveCodexResultEffectSchema,
  integrationRemoveMaiaAgentParametersEffectSchema,
  integrationRemoveMaiaAgentResultEffectSchema,
  integrationStatusCodexParametersEffectSchema,
  integrationStatusCodexResultEffectSchema,
  integrationStatusMaiaAgentParametersEffectSchema,
  integrationStatusMaiaAgentResultEffectSchema,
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

/** maia-agent shares the vendor CLI shape with one Session owner kind (D-447). */
export const integrationPlanMaiaAgentParametersSchema = makeEffectRuntimeSchema(
  integrationPlanMaiaAgentParametersEffectSchema,
);

export type IntegrationPlanMaiaAgentParameters = InferRuntimeSchema<
  typeof integrationPlanMaiaAgentParametersSchema
>;

export const integrationApplyMaiaAgentParametersSchema =
  makeEffectRuntimeSchema(integrationApplyMaiaAgentParametersEffectSchema);

export type IntegrationApplyMaiaAgentParameters = InferRuntimeSchema<
  typeof integrationApplyMaiaAgentParametersSchema
>;

export const integrationStatusMaiaAgentParametersSchema =
  makeEffectRuntimeSchema(integrationStatusMaiaAgentParametersEffectSchema);

export type IntegrationStatusMaiaAgentParameters = InferRuntimeSchema<
  typeof integrationStatusMaiaAgentParametersSchema
>;

export const integrationRemoveMaiaAgentParametersSchema =
  makeEffectRuntimeSchema(integrationRemoveMaiaAgentParametersEffectSchema);

export type IntegrationRemoveMaiaAgentParameters = InferRuntimeSchema<
  typeof integrationRemoveMaiaAgentParametersSchema
>;

export const integrationPlanMaiaAgentResultSchema = makeEffectRuntimeSchema(
  integrationPlanMaiaAgentResultEffectSchema,
);

export type IntegrationPlanMaiaAgentResult = InferRuntimeSchema<
  typeof integrationPlanMaiaAgentResultSchema
>;

export const integrationApplyMaiaAgentResultSchema = makeEffectRuntimeSchema(
  integrationApplyMaiaAgentResultEffectSchema,
);

export type IntegrationApplyMaiaAgentResult = InferRuntimeSchema<
  typeof integrationApplyMaiaAgentResultSchema
>;

export const integrationStatusMaiaAgentResultSchema = makeEffectRuntimeSchema(
  integrationStatusMaiaAgentResultEffectSchema,
);

export type IntegrationStatusMaiaAgentResult = InferRuntimeSchema<
  typeof integrationStatusMaiaAgentResultSchema
>;

export const integrationRemoveMaiaAgentResultSchema = makeEffectRuntimeSchema(
  integrationRemoveMaiaAgentResultEffectSchema,
);

export type IntegrationRemoveMaiaAgentResult = InferRuntimeSchema<
  typeof integrationRemoveMaiaAgentResultSchema
>;

export type IntegrationAuthorizationResult =
  | IntegrationApplyClaudeCodeResult
  | IntegrationApplyCodexResult
  | IntegrationApplyMaiaAgentResult
  | IntegrationApplyPiRpcResult
  | IntegrationPlanClaudeCodeResult
  | IntegrationPlanCodexResult
  | IntegrationPlanMaiaAgentResult
  | IntegrationPlanPiRpcResult
  | IntegrationRemoveClaudeCodeResult
  | IntegrationRemoveCodexResult
  | IntegrationRemoveMaiaAgentResult
  | IntegrationRemovePiRpcResult
  | IntegrationStatusClaudeCodeResult
  | IntegrationStatusCodexResult
  | IntegrationStatusMaiaAgentResult
  | IntegrationStatusPiRpcResult;
