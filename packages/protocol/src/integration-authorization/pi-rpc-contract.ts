import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  integrationApplyPiRpcParametersEffectSchema,
  integrationApplyPiRpcResultEffectSchema,
  integrationPlanPiRpcParametersEffectSchema,
  integrationPlanPiRpcResultEffectSchema,
  integrationRemovePiRpcParametersEffectSchema,
  integrationRemovePiRpcResultEffectSchema,
  integrationStatusPiRpcParametersEffectSchema,
  integrationStatusPiRpcResultEffectSchema,
  piRpcIntegrationAuthorizationEffectSchema,
  piRpcIntegrationAuthorizationStatusItemEffectSchema,
} from "./effect-schema.js";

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
