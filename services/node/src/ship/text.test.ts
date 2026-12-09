import { describe, expect, it } from "vitest";

import { defaultBody, defaultMessage, titleOf } from "./text.js";

describe("a ship's default text", () => {
  it("takes the Session's title as the message, else the branch", () => {
    expect(
      defaultMessage({ branch: "maia/w", sessionTitle: "  Fix\tthe\nlogin " }),
    ).toBe("Fix the login");
    expect(defaultMessage({ branch: "maia/w", sessionTitle: " " })).toBe(
      "Update maia/w",
    );
  });

  it("titles a pull request with the message's first line, within the byte bound", () => {
    expect(titleOf("Subject\n\nBody")).toBe("Subject");
    expect(new TextEncoder().encode(titleOf("é".repeat(300))).byteLength).toBe(
      256,
    );
  });

  it("prefers the template for the body, else the message after its subject", () => {
    expect(
      defaultBody({ message: "Subject", template: "## Why\r\n\u0007" }),
    ).toBe("## Why");
    expect(defaultBody({ message: "Subject\n\nDetails\there" })).toBe(
      "Details\there",
    );
    expect(defaultBody({ message: "Subject" })).toBe("");
  });
});
