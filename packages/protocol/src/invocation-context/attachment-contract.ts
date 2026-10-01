import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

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
