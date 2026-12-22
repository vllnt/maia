import { describe, expect, it } from "vitest";

import type { CommandFailure } from "../../../command/index.js";

import { askedLine, changedUnderThem, failureText, ruleLine } from "./words.js";

const SETTLED = [
  "approval_closed",
  "approval_expired",
  "approval_request_changed",
] as const;

describe("a failed answer that means the request changed", () => {
  it.each(SETTLED)("is an unknown refusal with the code %s", (code) => {
    expect(changedUnderThem({ code, reason: "unknown" })).toBe(true);
  });

  it("is a conflict, which is what a request the Node no longer holds comes back as", () => {
    expect(changedUnderThem({ reason: "conflict" })).toBe(true);
  });

  it.each<CommandFailure>([
    { reason: "unknown" },
    { code: "storage_failed", reason: "unknown" },
    { reason: "offline" },
    { reason: "denied" },
    { reason: "unavailable" },
    { code: "path_invalid", reason: "invalid" },
  ])("is not %j", (failure) => {
    expect(changedUnderThem(failure)).toBe(false);
  });
});

describe("the words of a failed answer", () => {
  it.each(SETTLED)(
    "say the answer was not recorded and the request is read again for %s",
    (code) => {
      const text = failureText({ code, reason: "unknown" });
      expect(text).toContain("your answer was not recorded");
      expect(text).toContain("read again");
    },
  );

  it("tell an expired request from one that was answered", () => {
    expect(
      failureText({ code: "approval_expired", reason: "unknown" }),
    ).toContain("expired");
    expect(
      failureText({ code: "approval_closed", reason: "unknown" }),
    ).toContain("already answered or closed");
  });

  it("say a retry sends the same answer when the Node did not answer", () => {
    const text = failureText({ reason: "offline" });
    expect(text).toContain("may or may not be recorded");
    expect(text).toContain("records it once");
  });

  it.each<[CommandFailure, string]>([
    [{ reason: "conflict" }, "gone or has changed"],
    [{ reason: "denied" }, "may not answer requests"],
    [{ reason: "unavailable" }, "does not take answers"],
    [{ code: "text_invalid", reason: "invalid" }, "did not accept the text"],
    [{ reason: "unknown" }, "could not record your answer"],
    [
      { code: "storage_failed", reason: "unknown" },
      "could not record your answer",
    ],
  ])("name %j", (failure, words) => {
    expect(failureText(failure)).toContain(words);
  });

  it("never show the code of a refusal it does not know", () => {
    expect(
      failureText({ code: "storage_failed", reason: "unknown" }),
    ).not.toContain("storage_failed");
  });
});

describe("the words of the approval card", () => {
  it("say who asks for what", () => {
    expect(askedLine({ executor: "claude-code", kind: "command" })).toBe(
      "claude-code asks to run a command.",
    );
    expect(askedLine({ executor: "codex-cli", kind: "tool" })).toBe(
      "codex-cli asks to call a tool.",
    );
  });

  it("give the whole rule, or say the Node named none", () => {
    expect(ruleLine("One.\nTwo.")).toBe("The rule that asked: One.\nTwo.");
    expect(ruleLine(" ")).toBe("The Node named no rule for this request.");
  });
});
