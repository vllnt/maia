import { describe, expect, it } from "vitest";

import { nodeAutomationActorId } from "../../node-automation/index.js";

import { routineActorId } from "./fires.js";

describe("the actor of a routine's scheduler", () => {
  it("is the Node's automation for that routine, which Project Pages match to name a routine's edit", () => {
    const routineId = `routine_${"a".repeat(32)}`;
    expect(routineActorId({ routineId })).toBe(
      nodeAutomationActorId("routine-scheduler", routineId),
    );
  });
});
