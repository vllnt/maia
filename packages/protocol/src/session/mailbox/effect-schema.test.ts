import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import {
  sessionInboxCheckParametersEffectSchema,
  sessionMessageSendParametersEffectSchema,
} from "./effect-schema.js";

const sends = Schema.is(sessionMessageSendParametersEffectSchema);
const checks = Schema.is(sessionInboxCheckParametersEffectSchema);

describe("a Session mailbox's parameters", () => {
  const message = {
    body: "The build is green.",
    commandId: "command_send",
    recipientSessionId: "session_peer",
    subject: "Build",
  };

  it("takes a subject and a body of 1 to their limit in UTF-8 bytes, without NUL", () => {
    expect(sends(message)).toBe(true);
    expect(sends({ ...message, subject: "é".repeat(64) })).toBe(true);
    expect(sends({ ...message, subject: "é".repeat(65) })).toBe(false);
    expect(sends({ ...message, body: "" })).toBe(false);
    expect(sends({ ...message, body: "a\0b" })).toBe(false);
    expect(sends({ ...message, body: "a".repeat(4097) })).toBe(false);
  });

  it("checks the inbox with no limit or a limit of at least 1", () => {
    expect([checks({}), checks({ limit: 1 }), checks({ limit: 0 })]).toEqual([
      true,
      true,
      false,
    ]);
  });
});
