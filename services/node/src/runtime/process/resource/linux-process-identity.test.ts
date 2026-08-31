import { describe, expect, it } from "vitest";

import {
  isStableOwnedLinuxProcess,
  parseLinuxProcessIdentity,
} from "./linux-process-identity.js";

const stat = (
  processId: number,
  processGroupId: number,
  startTimeTicks: bigint,
): string => {
  const fields = [
    "S",
    "1",
    String(processGroupId),
    String(processGroupId),
    "0",
    "-1",
    ...Array.from({ length: 9 }, () => "0"),
    "20",
    "0",
    "1",
    "0",
    String(startTimeTicks),
    "0",
    "0",
  ];
  return `${String(processId)} (command with ) delimiter) ${fields.join(" ")}`;
};

describe("Linux process identity", () => {
  it("parses the kernel PID, owner process group, and start tick", () => {
    expect(parseLinuxProcessIdentity(stat(101, 99, 12_345n))).toEqual({
      processGroupId: 99,
      processId: 101,
      startTimeTicks: 12_345n,
    });
  });

  it("rejects PID reuse and process-group migration before enrichment", () => {
    const expected = { processGroupId: 99, processId: 101 };
    const original = parseLinuxProcessIdentity(stat(101, 99, 12_345n));
    const reused = parseLinuxProcessIdentity(stat(101, 99, 12_346n));
    const migrated = parseLinuxProcessIdentity(stat(101, 100, 12_345n));
    expect(original).toBeDefined();
    expect(reused).toBeDefined();
    expect(migrated).toBeDefined();
    if (
      original === undefined ||
      reused === undefined ||
      migrated === undefined
    ) {
      throw new Error("The Linux process fixtures were invalid.");
    }
    expect(isStableOwnedLinuxProcess(expected, original, reused)).toBe(false);
    expect(isStableOwnedLinuxProcess(expected, original, migrated)).toBe(false);
  });

  it("fails closed on truncated or invalid procfs identities", () => {
    expect(parseLinuxProcessIdentity("101 (command) S 1 99")).toBeUndefined();
    expect(parseLinuxProcessIdentity(stat(101, 0, 12_345n))).toBeUndefined();
  });
});
