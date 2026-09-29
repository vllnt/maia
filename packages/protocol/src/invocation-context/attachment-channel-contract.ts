import type { InferRuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import { invocationAttachmentLocalIpcChannelEffectSchema } from "./attachment-channel-effect-schema.js";

export { INVOCATION_ATTACHMENT_CREDENTIAL_BYTES } from "./attachment-channel-effect-schema.js";

export const invocationAttachmentLocalIpcChannelSchema =
  makeEffectRuntimeSchema(invocationAttachmentLocalIpcChannelEffectSchema);
export type InvocationAttachmentLocalIpcChannel = InferRuntimeSchema<
  typeof invocationAttachmentLocalIpcChannelSchema
>;
