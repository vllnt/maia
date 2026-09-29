import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

export {
  type InvocationSessionAttachment,
  type InvocationSessionAttachmentIssue,
  invocationSessionAttachmentIssueSchema,
  invocationSessionAttachmentSchema,
} from "./attachment-contract.js";

import * as effectSchemas from "./effect-schema.js";

export const invocationContextShowParametersSchema = makeEffectRuntimeSchema(
  effectSchemas.invocationContextShowParametersEffectSchema,
);
export type InvocationContextShowParameters = InferRuntimeSchema<
  typeof invocationContextShowParametersSchema
>;

export const invocationContextShowResultSchema = makeEffectRuntimeSchema(
  effectSchemas.invocationContextShowResultEffectSchema,
);
export type InvocationContextShowResult = InferRuntimeSchema<
  typeof invocationContextShowResultSchema
>;

export type InvocationContextResult = InvocationContextShowResult;

export * from "./policy.js";
export * from "./version.js";
