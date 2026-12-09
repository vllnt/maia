import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  DEFAULT_SECRET_HEADER as defaultHeader,
  MAX_SECRET_VALUE_LENGTH as maximumValueLength,
  SECRET_AGGREGATE_TYPE as aggregateType,
  SECRET_PREVIEW_TTL_MILLISECONDS as previewTtl,
  SECRET_SCHEMA_VERSION as schemaVersion,
  secretHttpParametersEffectSchema,
  secretHttpResultEffectSchema,
  secretNameEffectSchema,
  secretReferenceParametersEffectSchema,
  secretReferenceResultEffectSchema,
  secretRequestedEffectSchema,
  secretRequestParametersEffectSchema,
  secretRequestResultEffectSchema,
  secretSetConfirmParametersEffectSchema,
  secretSetConfirmResultEffectSchema,
  secretSetEffectSchema,
  secretSetPreviewParametersEffectSchema,
  secretSetPreviewResultEffectSchema,
  secretUsedEffectSchema,
} from "./effect-schema.js";

export const secretNameSchema = makeEffectRuntimeSchema(secretNameEffectSchema);
export type SecretName = InferRuntimeSchema<typeof secretNameSchema>;

/** The payload of `secret.requested`: a name, a card and a Session, never a value. */
export const secretRequestedSchema = makeEffectRuntimeSchema(
  secretRequestedEffectSchema,
);
/** The payload of `secret.set`: a person and a name, never a value. */
export const secretSetSchema = makeEffectRuntimeSchema(secretSetEffectSchema);
export const secretUsedSchema = makeEffectRuntimeSchema(secretUsedEffectSchema);

export const secretReferenceParametersSchema = makeEffectRuntimeSchema(
  secretReferenceParametersEffectSchema,
);
export type SecretReferenceParameters = InferRuntimeSchema<
  typeof secretReferenceParametersSchema
>;
export const secretReferenceResultSchema = makeEffectRuntimeSchema(
  secretReferenceResultEffectSchema,
);
export type SecretReferenceResult = InferRuntimeSchema<
  typeof secretReferenceResultSchema
>;
export const secretHttpParametersSchema = makeEffectRuntimeSchema(
  secretHttpParametersEffectSchema,
);
export type SecretHttpParameters = InferRuntimeSchema<
  typeof secretHttpParametersSchema
>;
export const secretHttpResultSchema = makeEffectRuntimeSchema(
  secretHttpResultEffectSchema,
);
export type SecretHttpResult = InferRuntimeSchema<
  typeof secretHttpResultSchema
>;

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
 * refusal. The rest guard a use (SECRET-REQUEST): `secret_session_refused`
 * names a Session outside the secret's Workspace and Project, or one with
 * host authority, which could read the store itself, for any secret but the
 * one it asked for (D-198, amended).
 */
export const SECRET_ERROR_CODES = [
  "secret_already_set",
  "secret_answer_refused",
  "secret_not_set",
  "secret_origin_refused",
  "secret_preview_changed",
  "secret_preview_expired",
  "secret_reference_invalid",
  "secret_request_limit",
  "secret_session_refused",
  "secret_unbound",
] as const;
export type SecretErrorCode = (typeof SECRET_ERROR_CODES)[number];

// Keep public declarations independent of the private Effect schema module.
export const MAX_SECRET_VALUE_LENGTH: number = maximumValueLength;
export const DEFAULT_SECRET_HEADER: "authorization" = defaultHeader;
export const SECRET_AGGREGATE_TYPE: "secret" = aggregateType;
export const SECRET_PREVIEW_TTL_MILLISECONDS: number = previewTtl;
export const SECRET_SCHEMA_VERSION: "maia.secret/v1" = schemaVersion;
