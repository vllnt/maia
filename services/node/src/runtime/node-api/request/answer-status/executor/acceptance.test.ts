import { describe, expect, it } from "vitest";

import {
  acceptsInvocationCredential,
  localNodeCredentialsMatch,
} from "./acceptance.js";

describe("localNodeCredentialsMatch", () => {
  it("accepts the same value and refuses any other", () => {
    expect(localNodeCredentialsMatch("secret-a", "secret-a")).toBe(true);
    expect(localNodeCredentialsMatch("secret-a", "secret-b")).toBe(false);
  });

  it("refuses a value of another length", () => {
    expect(localNodeCredentialsMatch("secret-a", "secret-a-longer")).toBe(
      false,
    );
    expect(localNodeCredentialsMatch("secret-a", "")).toBe(false);
  });
});

describe("acceptsInvocationCredential", () => {
  it("accepts a request without an invocation attachment", () => {
    expect(acceptsInvocationCredential(undefined, "node.status")).toBe(true);
  });

  it("accepts a 32-byte attachment only on the Session inbox methods", () => {
    const attachment = new Uint8Array(32);
    expect(acceptsInvocationCredential(attachment, "session.inbox.check")).toBe(
      true,
    );
    expect(acceptsInvocationCredential(attachment, "node.status")).toBe(false);
  });

  it("refuses an attachment that is not 32 bytes", () => {
    expect(
      acceptsInvocationCredential(new Uint8Array(31), "session.inbox.check"),
    ).toBe(false);
  });
});
