import { describe, expect, it } from "vitest";

import { EXECUTOR_IDS, VENDOR_EXECUTOR_IDS } from "../executor/index.js";

import { SESSION_PERMISSION_MODES, SESSION_SPAWN_HARNESSES } from "./policy.js";

describe("executor ids", () => {
  it("draws the spawn list on the executor names", () => {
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
