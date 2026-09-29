import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  invocationSessionAttachmentEffectSchema,
  invocationSessionAttachmentIssueEffectSchema,
} from "./attachment-effect-schema.js";

export const invocationSessionAttachmentSchema = makeEffectRuntimeSchema(
  invocationSessionAttachmentEffectSchema,
);
export type InvocationSessionAttachment = InferRuntimeSchema<
  typeof invocationSessionAttachmentSchema
>;

export const invocationSessionAttachmentIssueSchema = makeEffectRuntimeSchema(
  invocationSessionAttachmentIssueEffectSchema,
);
export type InvocationSessionAttachmentIssue = InferRuntimeSchema<
  typeof invocationSessionAttachmentIssueSchema
>;
