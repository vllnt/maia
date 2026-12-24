import type { PermissionOption } from "@agentclientprotocol/sdk";
import { it } from "@effect/vitest";
import { describe, expect } from "vitest";

import { permissionResponse } from "./updates.js";

const option = (
  optionId: string,
  kind: PermissionOption["kind"],
): PermissionOption => ({ kind, name: optionId, optionId });

const ALL = [
  option("once", "allow_once"),
  option("always", "allow_always"),
  option("no", "reject_once"),
  option("never", "reject_always"),
];

describe("a person's decision on an ACP permission request", () => {
  it("selects allow_once alone and refuses allow_always even when forSession is true (F4)", () => {
    expect(
      permissionResponse(ALL, { decision: "approve", forSession: false }),
    ).toEqual({ outcome: { optionId: "once", outcome: "selected" } });
    expect(
      permissionResponse(ALL, { decision: "approve", forSession: true }),
    ).toEqual({ outcome: { optionId: "once", outcome: "selected" } });
    expect(
      permissionResponse([option("always", "allow_always")], {
        decision: "approve",
        forSession: true,
      }),
    ).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("selects a reject for a no, and cancels when the agent offers no option that matches", () => {
    expect(permissionResponse(ALL, { decision: "deny", reason: "no" })).toEqual(
      { outcome: { optionId: "no", outcome: "selected" } },
    );
    expect(
      permissionResponse([option("always", "allow_always")], {
        decision: "approve",
        forSession: false,
      }),
    ).toEqual({ outcome: { outcome: "cancelled" } });
    expect(
      permissionResponse([option("once", "allow_once")], {
        decision: "deny",
        reason: "no",
      }),
    ).toEqual({ outcome: { outcome: "cancelled" } });
  });
});
