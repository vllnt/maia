import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import { invocationAttachmentLocalIpcChannelEffectSchema } from "./attachment-channel-effect-schema.js";

export { INVOCATION_ATTACHMENT_CREDENTIAL_BYTES } from "./policy.js";

export const invocationAttachmentLocalIpcChannelSchema =
  makeEffectRuntimeSchema(invocationAttachmentLocalIpcChannelEffectSchema);
export type InvocationAttachmentLocalIpcChannel = InferRuntimeSchema<
  typeof invocationAttachmentLocalIpcChannelSchema
>;
