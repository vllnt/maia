import * as Schema from "effect/Schema";

export const INVOCATION_ATTACHMENT_CREDENTIAL_BYTES = 32;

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
