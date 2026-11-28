import { describe, expect, it } from "vitest";

import {
  decodeSkipped,
  needsOnboarding,
  nextStep,
  type OnboardingFacts,
  progressOf,
  resumeStep,
  settledCount,
} from "./steps";

const EMPTY: OnboardingFacts = {
  adopted: 0,
  machines: 0,
  projects: 0,
  usableAccounts: 0,
};

describe("progressOf", () => {
  it("completes a step from the Node's state alone", () => {
    const progress = progressOf(
      { ...EMPTY, projects: 2, usableAccounts: 1 },
      new Set(),
    );
    expect(progress).toEqual({
      done: "todo",
      executors: "complete",
      import: "todo",
      machines: "todo",
      projects: "complete",
    });
    expect(settledCount(progress)).toBe(2);
    expect(resumeStep(progress)).toBe("import");
  });

  it("counts a skip as settled, and completes Done when nothing is left", () => {
    const progress = progressOf(
      { ...EMPTY, projects: 1, usableAccounts: 1 },
      new Set(["import", "machines"]),
    );
    expect(progress.import).toBe("skipped");
    expect(progress.done).toBe("complete");
    expect(settledCount(progress)).toBe(4);
    expect(resumeStep(progress)).toBe("done");
  });

  it("prefers complete over a stale skip", () => {
    expect(
      progressOf({ ...EMPTY, machines: 1 }, new Set(["machines"])).machines,
    ).toBe("complete");
  });
});

describe("the step order and the first run", () => {
  it("walks the steps in order and stays on Done", () => {
    expect(nextStep("executors")).toBe("import");
    expect(nextStep("machines")).toBe("done");
    expect(nextStep("done")).toBe("done");
  });

  it("opens onboarding for a Node with no Project until dismissed", () => {
    expect(needsOnboarding(0, false)).toBe(true);
    expect(needsOnboarding(0, true)).toBe(false);
    expect(needsOnboarding(1, false)).toBe(false);
  });

  it("reads only step ids from stored text", () => {
    expect([...decodeSkipped('["import","nope",3]')]).toEqual(["import"]);
    expect(decodeSkipped("{").size).toBe(0);
    expect(decodeSkipped().size).toBe(0);
  });
});
