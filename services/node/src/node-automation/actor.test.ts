import { describe, expect, it } from "vitest";

import { isNodeAutomationActor, nodeAutomationActorId } from "./actor.js";

describe("node automation actor", () => {
  it("recognizes its purpose and no other actor", () => {
    expect(
      isNodeAutomationActor(
        "parent-wake",
        nodeAutomationActorId("parent-wake", "session_01"),
      ),
    ).toBe(true);
    expect(
      [
        nodeAutomationActorId("pr-watcher", "session_01"),
        "actor_local_user",
        "actor_session_01",
        "actor_node-automation_parent-waker_session_01",
      ].map((actorId) => isNodeAutomationActor("parent-wake", actorId)),
    ).toEqual([false, false, false, false]);
  });

  it("names the kind, the purpose and the subject", () => {
    expect(nodeAutomationActorId("routine-scheduler", "routine_01")).toBe(
      "actor_node-automation_routine-scheduler_routine_01",
    );
  });

  it("fits the actor columns of the receipt and journal tables", () => {
    const longest = nodeAutomationActorId(
      "routine-scheduler",
      `routine_${"f".repeat(32)}`,
    );

    expect(longest.length).toBeLessThanOrEqual(128);
    expect(longest).toMatch(/^[\w.:-]+$/);
    expect(longest).not.toBe("actor_local_user");
  });
});
