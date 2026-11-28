import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  MAX_WEBHOOK_PAGE_SIZE as maximumPageSize,
  MAX_WEBHOOKS as maximumWebhooks,
  storedWebhookSpecEffectSchema,
  WEBHOOK_AGGREGATE_TYPE as aggregateType,
  WEBHOOK_SCHEMA_VERSION as schemaVersion,
  webhookChangeEffectSchema,
  webhookDeliveryEffectSchema,
  webhookRecordEffectSchema,
  webhooksChangeConfirmParametersEffectSchema,
  webhooksChangeConfirmResultEffectSchema,
  webhooksChangePreviewParametersEffectSchema,
  webhooksChangePreviewResultEffectSchema,
  webhooksDeliveriesParametersEffectSchema,
  webhooksDeliveriesResultEffectSchema,
  webhooksListParametersEffectSchema,
  webhooksListResultEffectSchema,
  webhookSpecEffectSchema,
} from "./effect-schema.js";
import {
  HOOK_EVENT_KINDS as hookEventKinds,
  HOOK_SCHEMA_VERSION as hookSchemaVersion,
  hookBodyEffectSchema,
  MAX_HOOK_BODY_BYTES as maximumHookBodyBytes,
} from "./hook-effect-schema.js";

export const webhooksListParametersSchema = makeEffectRuntimeSchema(
  webhooksListParametersEffectSchema,
);
export type WebhooksListParameters = InferRuntimeSchema<
  typeof webhooksListParametersSchema
>;

export const webhooksListResultSchema = makeEffectRuntimeSchema(
  webhooksListResultEffectSchema,
);
export type WebhooksListResult = InferRuntimeSchema<
  typeof webhooksListResultSchema
>;

export const webhooksDeliveriesParametersSchema = makeEffectRuntimeSchema(
  webhooksDeliveriesParametersEffectSchema,
);
export type WebhooksDeliveriesParameters = InferRuntimeSchema<
  typeof webhooksDeliveriesParametersSchema
>;

export const webhooksDeliveriesResultSchema = makeEffectRuntimeSchema(
  webhooksDeliveriesResultEffectSchema,
);
export type WebhooksDeliveriesResult = InferRuntimeSchema<
  typeof webhooksDeliveriesResultSchema
>;

export const webhooksChangePreviewParametersSchema = makeEffectRuntimeSchema(
  webhooksChangePreviewParametersEffectSchema,
);
export type WebhooksChangePreviewParameters = InferRuntimeSchema<
  typeof webhooksChangePreviewParametersSchema
>;

export const webhooksChangePreviewResultSchema = makeEffectRuntimeSchema(
  webhooksChangePreviewResultEffectSchema,
);
export type WebhooksChangePreviewResult = InferRuntimeSchema<
  typeof webhooksChangePreviewResultSchema
>;

export const webhooksChangeConfirmParametersSchema = makeEffectRuntimeSchema(
  webhooksChangeConfirmParametersEffectSchema,
);
export type WebhooksChangeConfirmParameters = InferRuntimeSchema<
  typeof webhooksChangeConfirmParametersSchema
>;

export const webhooksChangeConfirmResultSchema = makeEffectRuntimeSchema(
  webhooksChangeConfirmResultEffectSchema,
);
export type WebhooksChangeConfirmResult = InferRuntimeSchema<
  typeof webhooksChangeConfirmResultSchema
>;

export const webhookSpecSchema = makeEffectRuntimeSchema(
  webhookSpecEffectSchema,
);
export type WebhookSpec = InferRuntimeSchema<typeof webhookSpecSchema>;

export const storedWebhookSpecSchema = makeEffectRuntimeSchema(
  storedWebhookSpecEffectSchema,
);

export const webhookRecordSchema = makeEffectRuntimeSchema(
  webhookRecordEffectSchema,
);
export type WebhookRecord = InferRuntimeSchema<typeof webhookRecordSchema>;

export const webhookDeliverySchema = makeEffectRuntimeSchema(
  webhookDeliveryEffectSchema,
);
export type WebhookDelivery = InferRuntimeSchema<typeof webhookDeliverySchema>;

export const webhookChangeSchema = makeEffectRuntimeSchema(
  webhookChangeEffectSchema,
);
export type WebhookChange = InferRuntimeSchema<typeof webhookChangeSchema>;

export const hookBodySchema = makeEffectRuntimeSchema(hookBodyEffectSchema);
export type HookBody = InferRuntimeSchema<typeof hookBodySchema>;

// Keep public declarations independent of the private Effect schema module.
export const HOOK_EVENT_KINDS: readonly string[] = hookEventKinds;
export const HOOK_SCHEMA_VERSION: "maia.hook.v1" = hookSchemaVersion;
export const MAX_HOOK_BODY_BYTES: number = maximumHookBodyBytes;
export const MAX_WEBHOOK_PAGE_SIZE: number = maximumPageSize;
export const MAX_WEBHOOKS: number = maximumWebhooks;
export const WEBHOOK_AGGREGATE_TYPE: "webhook" = aggregateType;
export const WEBHOOK_SCHEMA_VERSION: "maia.webhook/v1" = schemaVersion;
