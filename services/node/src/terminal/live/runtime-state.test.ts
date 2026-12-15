import { MAX_TERMINAL_FAILURE_MESSAGE_LENGTH } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { terminalFailure } from "./runtime-state.js";

describe("terminalFailure", () => {
  it("keeps the host's words and the step that failed", () => {
    expect(terminalFailure("launch", "internal: target_exec_failed")).toEqual({
      message: "internal: target_exec_failed",
      step: "launch",
    });
  });

  it("turns control characters into spaces and keeps no empty failure", () => {
    expect(terminalFailure("run", "line one\nline\u0007two")?.message).toBe(
      "line one line two",
    );
    expect(terminalFailure("run", " \n\t ")).toBeUndefined();
  });

  it("redacts a secret-shaped value before the Terminal keeps it", () => {
    const fake = ["sk", "-", "x".repeat(24)].join("");
    const failure = terminalFailure("launch", `start failed: token=${fake}`);
    expect(failure?.message).not.toContain(fake);
    expect(failure?.message).toContain("[REDACTED]");
  });

  it("caps long words at the protocol's length without splitting a character", () => {
    const long = `${"a".repeat(MAX_TERMINAL_FAILURE_MESSAGE_LENGTH - 2)}\u{1F600}${"b".repeat(10)}`;
    const message = terminalFailure("run", long)?.message ?? "";
    expect(message.length).toBeLessThanOrEqual(
      MAX_TERMINAL_FAILURE_MESSAGE_LENGTH,
    );
    expect(message.endsWith("…")).toBe(true);
    expect(message).not.toMatch(/\p{Cs}/u);
  });
});
