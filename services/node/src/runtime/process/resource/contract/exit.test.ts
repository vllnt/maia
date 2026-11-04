import { describe, expect, it } from "vitest";

import type { ProcessTerminationReason } from "./contract.js";
import { describeProcessExit, settlementReason } from "./exit.js";

/** A process exit reports an absent code or signal as null. */
const absent: null = JSON.parse("null");

describe("describeProcessExit", () => {
  it("names the exit code, a signal or the host phase, never the host's text", () => {
    expect(
      describeProcessExit({ code: 3, signal: absent, state: "exited" }),
    ).toBe("exit code 3");
    expect(
      describeProcessExit({ code: absent, signal: "SIGKILL", state: "exited" }),
    ).toBe("ended by SIGKILL");
    expect(
      describeProcessExit({
        code: absent,
        signal: "sk-ant-api03-never",
        state: "exited",
      }),
    ).toBe("exited");
    expect(
      describeProcessExit({
        hostFailure: {
          code: "limit_unavailable",
          diagnostic: "never repeated",
          phase: "launch",
        },
        reason: "host_failed",
        state: "failed",
      }),
    ).toBe("its process host failed at launch/limit_unavailable");
  });
});

const hostFailed = {
  hostFailure: {
    code: "resource_exhausted",
    diagnostic: "output_saturated",
    phase: "run",
  },
  reason: "host_failed",
  state: "failed",
} as const;

describe("settlementReason", () => {
  it("counts a reported host failure whether a stop or a closed scope came before it or after it", () => {
    // The host failure came first: no request is on the lifecycle at the settlement.
    expect(settlementReason(undefined, hostFailed)).toBe("host_failure");
    // The stop or the scope close came first, or came after the failure.
    expect(settlementReason("manual", hostFailed)).toBe("host_failure");
    expect(settlementReason("manager_scope_closed", hostFailed)).toBe(
      "host_failure",
    );
  });

  it("keeps an earlier cancel, revoke or limit cause", () => {
    const earlier: readonly ProcessTerminationReason[] = [
      "authorization_revoked",
      "cpu_time_limit",
      "memory_limit",
      "process_count_limit",
      "sampling_unavailable",
      "wall_time_limit",
    ];
    expect(
      earlier.map((reason) => settlementReason(reason, hostFailed)),
    ).toEqual(earlier);
  });

  it("lets a stop or a closed scope stand over every host failure but a saturation", () => {
    const codes = [
      "internal",
      "limit_unavailable",
      "outcome_unknown",
      "path_invalid",
      "platform_unsupported",
      "protocol_invalid",
      "resource_exhausted",
    ] as const;
    const settled = (
      requested: "manager_scope_closed" | "manual",
      code: (typeof codes)[number],
    ) =>
      settlementReason(requested, {
        hostFailure: { code, diagnostic: "text", phase: "run" },
        reason: "host_failed",
        state: "failed",
      });
    // An output that ended short because the Node asked for the end is `outcome_unknown`.
    expect(codes.map((code) => settled("manual", code))).toEqual([
      "manual",
      "manual",
      "manual",
      "manual",
      "manual",
      "manual",
      "host_failure",
    ]);
    expect(codes.map((code) => settled("manager_scope_closed", code))).toEqual([
      "manager_scope_closed",
      "manager_scope_closed",
      "manager_scope_closed",
      "manager_scope_closed",
      "manager_scope_closed",
      "manager_scope_closed",
      "host_failure",
    ]);
    // With no stop recorded, every host failure is the reason.
    expect(
      codes.map((code) =>
        settlementReason(undefined, {
          hostFailure: { code, diagnostic: "text", phase: "run" },
          reason: "host_failed",
          state: "failed",
        }),
      ),
    ).toEqual(codes.map(() => "host_failure"));
  });

  it("keeps a stop when the host did not report a failure", () => {
    expect(
      settlementReason("manual", {
        code: 0,
        signal: absent,
        state: "exited",
      }),
    ).toBe("manual");
    expect(
      settlementReason("manual", { reason: "host_failed", state: "failed" }),
    ).toBe("manual");
    expect(
      settlementReason(undefined, { reason: "host_failed", state: "failed" }),
    ).toBe("host_failure");
    expect(
      settlementReason(undefined, { code: 0, signal: absent, state: "exited" }),
    ).toBe("leader_exited");
  });
});
