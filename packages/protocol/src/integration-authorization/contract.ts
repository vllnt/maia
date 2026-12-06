import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type {
  InferRuntimeSchema,
  RuntimeSchema,
} from "../runtime-schema/index.js";

import type {
  IntegrationApplyClaudeCodeResult,
  IntegrationPlanClaudeCodeResult,
  IntegrationRemoveClaudeCodeResult,
  IntegrationStatusClaudeCodeResult,
} from "./claude-code-contract.js";
import {
  integrationApplyAntigravityParametersEffectSchema,
  integrationApplyAntigravityResultEffectSchema,
  integrationApplyCodexParametersEffectSchema,
  integrationApplyCodexResultEffectSchema,
  integrationApplyGrokCliParametersEffectSchema,
  integrationApplyGrokCliResultEffectSchema,
  integrationApplyMaiaAgentParametersEffectSchema,
  integrationApplyMaiaAgentResultEffectSchema,
  integrationApplyPiParametersEffectSchema,
  integrationApplyPiResultEffectSchema,
  integrationAuthorizationEffectSchema,
  integrationAuthorizationStatusItemEffectSchema,
  integrationPlanAntigravityParametersEffectSchema,
  integrationPlanAntigravityResultEffectSchema,
  integrationPlanCodexParametersEffectSchema,
  integrationPlanCodexResultEffectSchema,
  integrationPlanGrokCliParametersEffectSchema,
  integrationPlanGrokCliResultEffectSchema,
  integrationPlanMaiaAgentParametersEffectSchema,
  integrationPlanMaiaAgentResultEffectSchema,
  integrationPlanPiParametersEffectSchema,
  integrationPlanPiResultEffectSchema,
  integrationRemoveAntigravityParametersEffectSchema,
  integrationRemoveAntigravityResultEffectSchema,
  integrationRemoveCodexParametersEffectSchema,
  integrationRemoveCodexResultEffectSchema,
  integrationRemoveGrokCliParametersEffectSchema,
  integrationRemoveGrokCliResultEffectSchema,
  integrationRemoveMaiaAgentParametersEffectSchema,
  integrationRemoveMaiaAgentResultEffectSchema,
  integrationRemovePiParametersEffectSchema,
  integrationRemovePiResultEffectSchema,
  integrationStatusAntigravityParametersEffectSchema,
  integrationStatusAntigravityResultEffectSchema,
  integrationStatusCodexParametersEffectSchema,
  integrationStatusCodexResultEffectSchema,
  integrationStatusGrokCliParametersEffectSchema,
  integrationStatusGrokCliResultEffectSchema,
  integrationStatusMaiaAgentParametersEffectSchema,
  integrationStatusMaiaAgentResultEffectSchema,
  integrationStatusPiParametersEffectSchema,
  integrationStatusPiResultEffectSchema,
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

/* The ids come from this file's own types, so the declarations reach no other file. */
type ClaudeCodeId = IntegrationPlanClaudeCodeResult["integration"];
type MaiaAgentId = IntegrationPlanMaiaAgentParameters["integration"];
type PiId = IntegrationPlanPiParameters["integration"];

/**
 * A Claude Code result type with another single-owner integration's
 * literals: the integration and adapter id, the `<id>-session` owner kind
 * and the `integration.<verb>.<id>` method. The maia-agent and pi results
 * have Claude Code's shape, so naming them this way keeps the public
 * declarations from spelling each one out again (the declaration budget).
 * The compiler checks that each schema below decodes into its annotation,
 * and the contract test checks the reverse.
 */
type AsIntegration<TValue, TTo extends string> = TValue extends ClaudeCodeId
  ? TTo
  : TValue extends `${ClaudeCodeId}-session`
    ? `${TTo}-session`
    : TValue extends `integration.${infer TVerb}.${ClaudeCodeId}`
      ? `integration.${TVerb}.${TTo}`
      : // The sign-in owner is Claude Code's alone: no other integration has one.
        TValue extends readonly [`${ClaudeCodeId}-login`, ...unknown[]]
        ? never
        : TValue extends object
          ? {
              readonly [TKey in keyof TValue]: AsIntegration<TValue[TKey], TTo>;
            }
          : TValue;

export type IntegrationPlanMaiaAgentResult = AsIntegration<
  IntegrationPlanClaudeCodeResult,
  MaiaAgentId
>;

export const integrationPlanMaiaAgentResultSchema: RuntimeSchema<IntegrationPlanMaiaAgentResult> =
  makeEffectRuntimeSchema(integrationPlanMaiaAgentResultEffectSchema);

export type IntegrationApplyMaiaAgentResult = AsIntegration<
  IntegrationApplyClaudeCodeResult,
  MaiaAgentId
>;

export const integrationApplyMaiaAgentResultSchema: RuntimeSchema<IntegrationApplyMaiaAgentResult> =
  makeEffectRuntimeSchema(integrationApplyMaiaAgentResultEffectSchema);

export type IntegrationStatusMaiaAgentResult = AsIntegration<
  IntegrationStatusClaudeCodeResult,
  MaiaAgentId
>;

export const integrationStatusMaiaAgentResultSchema: RuntimeSchema<IntegrationStatusMaiaAgentResult> =
  makeEffectRuntimeSchema(integrationStatusMaiaAgentResultEffectSchema);

export type IntegrationRemoveMaiaAgentResult = AsIntegration<
  IntegrationRemoveClaudeCodeResult,
  MaiaAgentId
>;

export const integrationRemoveMaiaAgentResultSchema: RuntimeSchema<IntegrationRemoveMaiaAgentResult> =
  makeEffectRuntimeSchema(integrationRemoveMaiaAgentResultEffectSchema);

/** pi shares the vendor CLI shape with one Session owner kind (D-447). */
export const integrationPlanPiParametersSchema = makeEffectRuntimeSchema(
  integrationPlanPiParametersEffectSchema,
);

export type IntegrationPlanPiParameters = InferRuntimeSchema<
  typeof integrationPlanPiParametersSchema
>;

export const integrationApplyPiParametersSchema = makeEffectRuntimeSchema(
  integrationApplyPiParametersEffectSchema,
);

export type IntegrationApplyPiParameters = InferRuntimeSchema<
  typeof integrationApplyPiParametersSchema
>;

export const integrationStatusPiParametersSchema = makeEffectRuntimeSchema(
  integrationStatusPiParametersEffectSchema,
);

export type IntegrationStatusPiParameters = InferRuntimeSchema<
  typeof integrationStatusPiParametersSchema
>;

export const integrationRemovePiParametersSchema = makeEffectRuntimeSchema(
  integrationRemovePiParametersEffectSchema,
);

export type IntegrationRemovePiParameters = InferRuntimeSchema<
  typeof integrationRemovePiParametersSchema
>;

export type IntegrationPlanPiResult = AsIntegration<
  IntegrationPlanClaudeCodeResult,
  PiId
>;

export const integrationPlanPiResultSchema: RuntimeSchema<IntegrationPlanPiResult> =
  makeEffectRuntimeSchema(integrationPlanPiResultEffectSchema);

export type IntegrationApplyPiResult = AsIntegration<
  IntegrationApplyClaudeCodeResult,
  PiId
>;

export const integrationApplyPiResultSchema: RuntimeSchema<IntegrationApplyPiResult> =
  makeEffectRuntimeSchema(integrationApplyPiResultEffectSchema);

export type IntegrationStatusPiResult = AsIntegration<
  IntegrationStatusClaudeCodeResult,
  PiId
>;

export const integrationStatusPiResultSchema: RuntimeSchema<IntegrationStatusPiResult> =
  makeEffectRuntimeSchema(integrationStatusPiResultEffectSchema);

export type IntegrationRemovePiResult = AsIntegration<
  IntegrationRemoveClaudeCodeResult,
  PiId
>;

export const integrationRemovePiResultSchema: RuntimeSchema<IntegrationRemovePiResult> =
  makeEffectRuntimeSchema(integrationRemovePiResultEffectSchema);

/** antigravity, an ACP agent, shares the vendor CLI shape with one Session owner kind (D-447, H4). */
export const integrationPlanAntigravityParametersSchema =
  makeEffectRuntimeSchema(integrationPlanAntigravityParametersEffectSchema);

export type IntegrationPlanAntigravityParameters = InferRuntimeSchema<
  typeof integrationPlanAntigravityParametersSchema
>;

export const integrationApplyAntigravityParametersSchema =
  makeEffectRuntimeSchema(integrationApplyAntigravityParametersEffectSchema);

export type IntegrationApplyAntigravityParameters = InferRuntimeSchema<
  typeof integrationApplyAntigravityParametersSchema
>;

export const integrationStatusAntigravityParametersSchema =
  makeEffectRuntimeSchema(integrationStatusAntigravityParametersEffectSchema);

export type IntegrationStatusAntigravityParameters = InferRuntimeSchema<
  typeof integrationStatusAntigravityParametersSchema
>;

export const integrationRemoveAntigravityParametersSchema =
  makeEffectRuntimeSchema(integrationRemoveAntigravityParametersEffectSchema);

export type IntegrationRemoveAntigravityParameters = InferRuntimeSchema<
  typeof integrationRemoveAntigravityParametersSchema
>;

type AntigravityId = IntegrationPlanAntigravityParameters["integration"];

export type IntegrationPlanAntigravityResult = AsIntegration<
  IntegrationPlanClaudeCodeResult,
  AntigravityId
>;

export const integrationPlanAntigravityResultSchema: RuntimeSchema<IntegrationPlanAntigravityResult> =
  makeEffectRuntimeSchema(integrationPlanAntigravityResultEffectSchema);

export type IntegrationApplyAntigravityResult = AsIntegration<
  IntegrationApplyClaudeCodeResult,
  AntigravityId
>;

export const integrationApplyAntigravityResultSchema: RuntimeSchema<IntegrationApplyAntigravityResult> =
  makeEffectRuntimeSchema(integrationApplyAntigravityResultEffectSchema);

export type IntegrationStatusAntigravityResult = AsIntegration<
  IntegrationStatusClaudeCodeResult,
  AntigravityId
>;

export const integrationStatusAntigravityResultSchema: RuntimeSchema<IntegrationStatusAntigravityResult> =
  makeEffectRuntimeSchema(integrationStatusAntigravityResultEffectSchema);

export type IntegrationRemoveAntigravityResult = AsIntegration<
  IntegrationRemoveClaudeCodeResult,
  AntigravityId
>;

export const integrationRemoveAntigravityResultSchema: RuntimeSchema<IntegrationRemoveAntigravityResult> =
  makeEffectRuntimeSchema(integrationRemoveAntigravityResultEffectSchema);

/** grok-cli, an ACP agent, shares the vendor CLI shape with one Session owner kind (D-447, H4). */
export const integrationPlanGrokCliParametersSchema = makeEffectRuntimeSchema(
  integrationPlanGrokCliParametersEffectSchema,
);

export type IntegrationPlanGrokCliParameters = InferRuntimeSchema<
  typeof integrationPlanGrokCliParametersSchema
>;

export const integrationApplyGrokCliParametersSchema = makeEffectRuntimeSchema(
  integrationApplyGrokCliParametersEffectSchema,
);

export type IntegrationApplyGrokCliParameters = InferRuntimeSchema<
  typeof integrationApplyGrokCliParametersSchema
>;

export const integrationStatusGrokCliParametersSchema = makeEffectRuntimeSchema(
  integrationStatusGrokCliParametersEffectSchema,
);

export type IntegrationStatusGrokCliParameters = InferRuntimeSchema<
  typeof integrationStatusGrokCliParametersSchema
>;

export const integrationRemoveGrokCliParametersSchema = makeEffectRuntimeSchema(
  integrationRemoveGrokCliParametersEffectSchema,
);

export type IntegrationRemoveGrokCliParameters = InferRuntimeSchema<
  typeof integrationRemoveGrokCliParametersSchema
>;

type GrokCliId = IntegrationPlanGrokCliParameters["integration"];

export type IntegrationPlanGrokCliResult = AsIntegration<
  IntegrationPlanClaudeCodeResult,
  GrokCliId
>;

export const integrationPlanGrokCliResultSchema: RuntimeSchema<IntegrationPlanGrokCliResult> =
  makeEffectRuntimeSchema(integrationPlanGrokCliResultEffectSchema);

export type IntegrationApplyGrokCliResult = AsIntegration<
  IntegrationApplyClaudeCodeResult,
  GrokCliId
>;

export const integrationApplyGrokCliResultSchema: RuntimeSchema<IntegrationApplyGrokCliResult> =
  makeEffectRuntimeSchema(integrationApplyGrokCliResultEffectSchema);

export type IntegrationStatusGrokCliResult = AsIntegration<
  IntegrationStatusClaudeCodeResult,
  GrokCliId
>;

export const integrationStatusGrokCliResultSchema: RuntimeSchema<IntegrationStatusGrokCliResult> =
  makeEffectRuntimeSchema(integrationStatusGrokCliResultEffectSchema);

export type IntegrationRemoveGrokCliResult = AsIntegration<
  IntegrationRemoveClaudeCodeResult,
  GrokCliId
>;

export const integrationRemoveGrokCliResultSchema: RuntimeSchema<IntegrationRemoveGrokCliResult> =
  makeEffectRuntimeSchema(integrationRemoveGrokCliResultEffectSchema);

export type IntegrationAuthorizationResult =
  | IntegrationApplyAntigravityResult
  | IntegrationApplyClaudeCodeResult
  | IntegrationApplyCodexResult
  | IntegrationApplyGrokCliResult
  | IntegrationApplyMaiaAgentResult
  | IntegrationApplyPiResult
  | IntegrationApplyPiRpcResult
  | IntegrationPlanAntigravityResult
  | IntegrationPlanClaudeCodeResult
  | IntegrationPlanCodexResult
  | IntegrationPlanGrokCliResult
  | IntegrationPlanMaiaAgentResult
  | IntegrationPlanPiResult
  | IntegrationPlanPiRpcResult
  | IntegrationRemoveAntigravityResult
  | IntegrationRemoveClaudeCodeResult
  | IntegrationRemoveCodexResult
  | IntegrationRemoveGrokCliResult
  | IntegrationRemoveMaiaAgentResult
  | IntegrationRemovePiResult
  | IntegrationRemovePiRpcResult
  | IntegrationStatusAntigravityResult
  | IntegrationStatusClaudeCodeResult
  | IntegrationStatusCodexResult
  | IntegrationStatusGrokCliResult
  | IntegrationStatusMaiaAgentResult
  | IntegrationStatusPiResult
  | IntegrationStatusPiRpcResult;
