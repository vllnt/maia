import { describe, expect, it } from "vitest";

import {
  EXECUTOR_IDS,
  SESSION_PERMISSION_MODES,
  SESSION_SPAWN_HARNESSES,
  VENDOR_EXECUTOR_IDS,
} from "./policy.js";

describe("executor ids", () => {
  it("names each executor once, and the vendor and spawn lists draw on the same names", () => {
    expect(Object.values(EXECUTOR_IDS).toSorted()).toEqual([
      "claude-code",
      "codex-cli",
      "maia-agent",
      "pi",
    ]);
    expect(VENDOR_EXECUTOR_IDS).toEqual([
      EXECUTOR_IDS.claudeCode,
      EXECUTOR_IDS.codex,
    ]);
    expect(SESSION_SPAWN_HARNESSES).toEqual([
      EXECUTOR_IDS.maiaAgent,
      EXECUTOR_IDS.pi,
    ]);
  });

  it("keys each vendor permission table by a vendor id", () => {
    expect(Object.keys(SESSION_PERMISSION_MODES).toSorted()).toEqual(
      [...VENDOR_EXECUTOR_IDS].toSorted(),
    );
  });
});
