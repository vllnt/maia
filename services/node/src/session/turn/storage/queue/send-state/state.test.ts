import { describe, expect, it } from "vitest";

import { notRunningStep, SENDABLE_STATES } from "./index.js";

describe("which Sessions take a turn", () => {
  it("takes one while the Session starts, runs or recovers", () => {
    expect([...SENDABLE_STATES].sort()).toStrictEqual([
      "recovering",
      "running",
      "starting",
    ]);
  });

  it("names the step that makes any other Session take one", () => {
    expect(notRunningStep("idle")).toBe("start it, then send the turn");
    expect(notRunningStep("stopping")).toBe(
      "send the turn again once it stopped",
    );
    expect(notRunningStep("stopped")).toBe("resume it, then send the turn");
  });
});
