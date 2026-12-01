import { describe, expect, it } from "vitest";

import { EXECUTOR_IDS, VENDOR_EXECUTOR_IDS } from "./policy.js";

describe("executor ids", () => {
  it("names each executor once, and the vendor list draws on the same names", () => {
    expect(Object.values(EXECUTOR_IDS).toSorted()).toEqual([
      "antigravity",
      "claude-code",
      "codex-cli",
      "grok-cli",
      "maia-agent",
      "pi",
    ]);
    expect(VENDOR_EXECUTOR_IDS).toEqual([
      EXECUTOR_IDS.claudeCode,
      EXECUTOR_IDS.codex,
    ]);
  });
});
