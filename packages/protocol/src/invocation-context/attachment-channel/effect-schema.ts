import * as Schema from "effect/Schema";

import { INVOCATION_ATTACHMENT_CREDENTIAL_BYTES } from "../policy/index.js";

const invocationAttachmentLocalIpcCredentialEffectSchema =
  Schema.Uint8ArrayFromHex.check(
    Schema.makeFilter(
      (credential: Uint8Array) =>
        credential.byteLength === INVOCATION_ATTACHMENT_CREDENTIAL_BYTES,
      {
        expected: "a 32-byte Invocation attachment credential",
      },
    ),
  );

export const invocationAttachmentLocalIpcChannelEffectSchema = Schema.Struct({
  credential: invocationAttachmentLocalIpcCredentialEffectSchema,
});
