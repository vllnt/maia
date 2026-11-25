import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  MAX_SECRET_VALUE_LENGTH as maximumValueLength,
  SECRET_AGGREGATE_TYPE as aggregateType,
  SECRET_PREVIEW_TTL_MILLISECONDS as previewTtl,
  SECRET_SCHEMA_VERSION as schemaVersion,
  secretNameEffectSchema,
  secretRequestedEffectSchema,
  secretRequestParametersEffectSchema,
  secretRequestResultEffectSchema,
  secretSetConfirmParametersEffectSchema,
  secretSetConfirmResultEffectSchema,
  secretSetEffectSchema,
  secretSetPreviewParametersEffectSchema,
  secretSetPreviewResultEffectSchema,
} from "./effect-schema.js";

export const secretNameSchema = makeEffectRuntimeSchema(secretNameEffectSchema);
export type SecretName = InferRuntimeSchema<typeof secretNameSchema>;

/** The payload of `secret.requested`: a name, a card and a Session, never a value. */
export const secretRequestedSchema = makeEffectRuntimeSchema(
  secretRequestedEffectSchema,
);
/** The payload of `secret.set`: a person and a name, never a value. */
export const secretSetSchema = makeEffectRuntimeSchema(secretSetEffectSchema);

export const secretRequestParametersSchema = makeEffectRuntimeSchema(
  secretRequestParametersEffectSchema,
);
export type SecretRequestParameters = InferRuntimeSchema<
  typeof secretRequestParametersSchema
>;

export const secretRequestResultSchema = makeEffectRuntimeSchema(
  secretRequestResultEffectSchema,
);
export type SecretRequestResult = InferRuntimeSchema<
  typeof secretRequestResultSchema
>;

export const secretSetPreviewParametersSchema = makeEffectRuntimeSchema(
  secretSetPreviewParametersEffectSchema,
);
export type SecretSetPreviewParameters = InferRuntimeSchema<
  typeof secretSetPreviewParametersSchema
>;

export const secretSetPreviewResultSchema = makeEffectRuntimeSchema(
  secretSetPreviewResultEffectSchema,
);
export type SecretSetPreviewResult = InferRuntimeSchema<
  typeof secretSetPreviewResultSchema
>;

export const secretSetConfirmParametersSchema = makeEffectRuntimeSchema(
  secretSetConfirmParametersEffectSchema,
);
export type SecretSetConfirmParameters = InferRuntimeSchema<
  typeof secretSetConfirmParametersSchema
>;

export const secretSetConfirmResultSchema = makeEffectRuntimeSchema(
  secretSetConfirmResultEffectSchema,
);
export type SecretSetConfirmResult = InferRuntimeSchema<
  typeof secretSetConfirmResultSchema
>;

/**
 * Typed failures a secret client branches on. A person sets a value with
 * `secret.set.confirm`, so the Node refuses a typed answer to a secret
 * request. A secret that holds a value refuses a second request or set. A
 * preview that ran out, or no longer matches its confirmation, fails the
 * confirmation. A Session past its limit of open secret requests gets a
 * refusal.
 */
export const SECRET_ERROR_CODES = [
  "secret_already_set",
  "secret_answer_refused",
  "secret_preview_changed",
  "secret_preview_expired",
  "secret_request_limit",
] as const;
export type SecretErrorCode = (typeof SECRET_ERROR_CODES)[number];

// Keep public declarations independent of the private Effect schema module.
export const MAX_SECRET_VALUE_LENGTH: number = maximumValueLength;
export const SECRET_AGGREGATE_TYPE: "secret" = aggregateType;
export const SECRET_PREVIEW_TTL_MILLISECONDS: number = previewTtl;
export const SECRET_SCHEMA_VERSION: "maia.secret/v1" = schemaVersion;
