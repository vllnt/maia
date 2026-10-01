import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  agentPermissionConfirmParametersEffectSchema,
  agentPermissionConfirmResultEffectSchema,
  agentPermissionGrantEffectSchema,
  agentPermissionPreviewParametersEffectSchema,
  agentPermissionPreviewResultEffectSchema,
} from "./agent-permission-effect-schema.js";

export const agentPermissionPreviewParametersSchema = makeEffectRuntimeSchema(
  agentPermissionPreviewParametersEffectSchema,
);

export const agentPermissionConfirmParametersSchema = makeEffectRuntimeSchema(
  agentPermissionConfirmParametersEffectSchema,
);

export const agentPermissionPreviewResultSchema = makeEffectRuntimeSchema(
  agentPermissionPreviewResultEffectSchema,
);

export const agentPermissionConfirmResultSchema = makeEffectRuntimeSchema(
  agentPermissionConfirmResultEffectSchema,
);

export const agentPermissionGrantSchema = makeEffectRuntimeSchema(
  agentPermissionGrantEffectSchema,
);

export type AgentPermissionPreviewParameters = InferRuntimeSchema<
  typeof agentPermissionPreviewParametersSchema
>;

export type AgentPermissionConfirmParameters = InferRuntimeSchema<
  typeof agentPermissionConfirmParametersSchema
>;

export type AgentPermissionPreviewResult = InferRuntimeSchema<
  typeof agentPermissionPreviewResultSchema
>;

export type AgentPermissionConfirmResult = InferRuntimeSchema<
  typeof agentPermissionConfirmResultSchema
>;

export type AgentPermissionGrant = InferRuntimeSchema<
  typeof agentPermissionGrantSchema
>;
