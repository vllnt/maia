import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  AGENT_AGGREGATE_TYPE as aggregateType,
  AGENT_SCHEMA_VERSION as schemaVersion,
  agentChangeEffectSchema,
  agentRecordEffectSchema,
  agentsChangeConfirmParametersEffectSchema,
  agentsChangeConfirmResultEffectSchema,
  agentsChangePreviewParametersEffectSchema,
  agentsChangePreviewResultEffectSchema,
  agentsDetectParametersEffectSchema,
  agentsDetectResultEffectSchema,
  agentsListParametersEffectSchema,
  agentsListResultEffectSchema,
  agentSpecEffectSchema,
  agentsShowParametersEffectSchema,
  agentsShowResultEffectSchema,
  MAX_AGENT_INSTRUCTION_BYTES as maximumInstructionBytes,
  MAX_AGENT_PAGE_SIZE as maximumPageSize,
} from "./effect-schema.js";

export const agentSpecSchema = makeEffectRuntimeSchema(agentSpecEffectSchema);
export type AgentSpec = InferRuntimeSchema<typeof agentSpecSchema>;
export const agentRecordSchema = makeEffectRuntimeSchema(
  agentRecordEffectSchema,
);
export type AgentRecord = InferRuntimeSchema<typeof agentRecordSchema>;
export const agentChangeSchema = makeEffectRuntimeSchema(
  agentChangeEffectSchema,
);
export type AgentChange = InferRuntimeSchema<typeof agentChangeSchema>;

export const agentsDetectParametersSchema = makeEffectRuntimeSchema(
  agentsDetectParametersEffectSchema,
);
export type AgentsDetectParameters = InferRuntimeSchema<
  typeof agentsDetectParametersSchema
>;
export const agentsDetectResultSchema = makeEffectRuntimeSchema(
  agentsDetectResultEffectSchema,
);
export type AgentsDetectResult = InferRuntimeSchema<
  typeof agentsDetectResultSchema
>;
export const agentsListParametersSchema = makeEffectRuntimeSchema(
  agentsListParametersEffectSchema,
);
export type AgentsListParameters = InferRuntimeSchema<
  typeof agentsListParametersSchema
>;
export const agentsListResultSchema = makeEffectRuntimeSchema(
  agentsListResultEffectSchema,
);
export type AgentsListResult = InferRuntimeSchema<
  typeof agentsListResultSchema
>;
export const agentsShowParametersSchema = makeEffectRuntimeSchema(
  agentsShowParametersEffectSchema,
);
export type AgentsShowParameters = InferRuntimeSchema<
  typeof agentsShowParametersSchema
>;
export const agentsShowResultSchema = makeEffectRuntimeSchema(
  agentsShowResultEffectSchema,
);
export type AgentsShowResult = InferRuntimeSchema<
  typeof agentsShowResultSchema
>;
export const agentsChangePreviewParametersSchema = makeEffectRuntimeSchema(
  agentsChangePreviewParametersEffectSchema,
);
export type AgentsChangePreviewParameters = InferRuntimeSchema<
  typeof agentsChangePreviewParametersSchema
>;
export const agentsChangePreviewResultSchema = makeEffectRuntimeSchema(
  agentsChangePreviewResultEffectSchema,
);
export type AgentsChangePreviewResult = InferRuntimeSchema<
  typeof agentsChangePreviewResultSchema
>;
export const agentsChangeConfirmParametersSchema = makeEffectRuntimeSchema(
  agentsChangeConfirmParametersEffectSchema,
);
export type AgentsChangeConfirmParameters = InferRuntimeSchema<
  typeof agentsChangeConfirmParametersSchema
>;
export const agentsChangeConfirmResultSchema = makeEffectRuntimeSchema(
  agentsChangeConfirmResultEffectSchema,
);
export type AgentsChangeConfirmResult = InferRuntimeSchema<
  typeof agentsChangeConfirmResultSchema
>;

// Keep public declarations independent of the private Effect schema module.
export const AGENT_AGGREGATE_TYPE: "agent" = aggregateType;
export const AGENT_SCHEMA_VERSION: "maia.agent/v1" = schemaVersion;
export const MAX_AGENT_INSTRUCTION_BYTES: number = maximumInstructionBytes;
export const MAX_AGENT_PAGE_SIZE: number = maximumPageSize;
