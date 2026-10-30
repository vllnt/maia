import { describe, expect, it } from "vitest";

import { describeProcessExit } from "./exit.js";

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
