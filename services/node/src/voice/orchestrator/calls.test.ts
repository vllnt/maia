import { describe, expect, it } from "vitest";

import { actionFromUnknown, rejectionMessage } from "./calls.js";

describe("actionFromUnknown", () => {
  it("names the two known tool calls", () => {
    expect(actionFromUnknown({ args: { action: "ask" } })).toBe("ask");
    expect(actionFromUnknown({ args: { action: "status" } })).toBe("status");
  });

  it.each([
    { args: { action: "stop" } },
    { args: "ask" },
    { action: "ask" },
    "ask",
    undefined,
  ])("reports %j as unknown", (call) => {
    expect(actionFromUnknown(call)).toBe("unknown");
  });
});

describe("rejectionMessage", () => {
  it.each([
    "bridge_unavailable",
    "call_conflict",
    "capacity_exceeded",
    "invalid_input",
    "scope_stale",
  ] as const)("gives %s a readable message", (code) => {
    expect(rejectionMessage(code)).toMatch(/^[A-Z].+\.$/u);
  });
});
