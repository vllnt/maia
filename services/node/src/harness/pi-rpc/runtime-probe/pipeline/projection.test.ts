import { describe, expect, it } from "vitest";

import { piRpcFailure } from "../../contract/index.js";

import { piFailureReason } from "./projection.js";

describe("piFailureReason", () => {
  it("names a rejected command as the failed automatic-work disable", () => {
    expect(piFailureReason(piRpcFailure("command_rejected", "no"))).toBe(
      "automatic_work_disable_failed",
    );
  });

  it("names an invalid request as an identity mismatch", () => {
    expect(piFailureReason(piRpcFailure("invalid_request", "no"))).toBe(
      "identity_mismatch",
    );
  });

  it.each([
    "input_limit_exceeded",
    "output_limit_exceeded",
    "protocol_invalid",
  ] as const)("names %s as an invalid protocol", (reason) => {
    expect(piFailureReason(piRpcFailure(reason, "no"))).toBe(
      "protocol_invalid",
    );
  });

  it.each(["runtime_exited", "saturated", "transport_failed"] as const)(
    "names %s as a failed handshake",
    (reason) => {
      expect(piFailureReason(piRpcFailure(reason, "no"))).toBe(
        "handshake_failed",
      );
    },
  );
});
