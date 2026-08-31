import { describe, expect, it } from "vitest";

import {
  INVOCATION_ATTACHMENT_CREDENTIAL_BYTES,
  invocationAttachmentLocalIpcChannelSchema,
} from "./attachment-channel-contract.js";

const credential = "ab".repeat(INVOCATION_ATTACHMENT_CREDENTIAL_BYTES);

describe("Invocation attachment private local-IPC channel", () => {
  it("accepts a 32-byte credential and rejects selectors or raw locators", () => {
    const parsed = invocationAttachmentLocalIpcChannelSchema.parse({
      credential,
    });
    expect(parsed.credential).toEqual(
      Uint8Array.from(Buffer.from(credential, "hex")),
    );
    expect(parsed.credential.byteLength).toBe(
      INVOCATION_ATTACHMENT_CREDENTIAL_BYTES,
    );
    expect(
      invocationAttachmentLocalIpcChannelSchema.safeParse({
        credential,
        sessionId: "session_01",
      }).success,
    ).toBe(false);
    expect(
      invocationAttachmentLocalIpcChannelSchema.safeParse({
        credential,
        processOwnerId: "process_owner_01",
      }).success,
    ).toBe(false);
    expect(
      invocationAttachmentLocalIpcChannelSchema.safeParse({
        locator: "attachment-handle-01",
      }).success,
    ).toBe(false);
    expect(
      invocationAttachmentLocalIpcChannelSchema.safeParse({
        credential: "aa".repeat(INVOCATION_ATTACHMENT_CREDENTIAL_BYTES - 1),
      }).success,
    ).toBe(false);
    expect(
      invocationAttachmentLocalIpcChannelSchema.safeParse({
        credential: `sha256:${"a".repeat(64)}`,
      }).success,
    ).toBe(false);
  });
});
