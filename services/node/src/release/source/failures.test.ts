import { describe, expect, it } from "vitest";

import { networkFailure, unreachable } from "./failures.js";

describe("unreachable", () => {
  it("names what could not be fetched and why", () => {
    const error = unreachable("the release list", "timeout");
    expect(error.code).toBe("release_failed");
    expect(error.message).toBe("Could not fetch the release list (timeout).");
  });

  it("leaves out the reason when there is none", () => {
    expect(unreachable("the release list").message).toBe(
      "Could not fetch the release list.",
    );
  });
});

describe("networkFailure", () => {
  it("reports the system error code of the failure", () => {
    expect(
      networkFailure("the release list", { code: "ECONNRESET" }).message,
    ).toBe("Could not fetch the release list (ECONNRESET).");
  });

  it("finds a code in the cause chain", () => {
    expect(
      networkFailure("the release list", { cause: { code: "ETIMEDOUT" } })
        .message,
    ).toContain("(ETIMEDOUT)");
  });

  it("never copies anything but a plain error code into the message", () => {
    const message = networkFailure("the release list", {
      code: "https://example.com/?q=value",
    }).message;
    expect(message).toContain("(network error)");
    expect(message).not.toContain("example.com");
  });
});
