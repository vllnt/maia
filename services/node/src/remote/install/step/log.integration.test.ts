import { describe, expect, it, vi } from "vitest";

import { useLocalInstall } from "../testing/local-install.js";
import { upgradeSteps } from "../testing/upgrade.js";

vi.setConfig({ testTimeout: 60_000 });
useLocalInstall();

describe("the steps an install logs", () => {
  it("logs each step of an upgrade in order, with the restore point before the drain", async () => {
    const { steps } = await upgradeSteps();
    expect(steps.filter((step) => step.endsWith("state=start"))).toEqual([
      "step=upload state=start",
      "step=verify state=start",
      "step=restore-point state=start",
      "step=drain state=start",
      "step=swap state=start",
      "step=ready state=start",
      "step=prune state=start",
    ]);
    expect(steps.at(-1)).toBe("step=prune state=ok");
    expect(steps.join("\n")).not.toContain("failed");
  });

  it("logs a rollback as ok when it succeeded, after the step that failed", async () => {
    const { result, steps } = await upgradeSteps("session_gone");
    expect(result._tag === "Failure" && result.failure.code).toBe(
      "rolled_back",
    );
    // The lost Session fails the readiness step, then the rollback works.
    expect(steps).toContain("step=ready state=failed");
    expect(steps).not.toContain("step=ready state=ok");
    expect(steps).toContain("step=rollback state=start");
    expect(steps.at(-1)).toBe("step=rollback state=ok");
    expect(steps).not.toContain("step=prune state=start");
  });
});
