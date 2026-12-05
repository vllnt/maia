import { expect, test } from "@playwright/test";

import {
  at,
  call,
  cli,
  commandId,
  settled,
  spawnChild,
  startSession,
  textAt,
  useNode,
} from "./primitives.ts";

/**
 * A parent gives its child a goal through its own goal tools: set, show,
 * mark a definition-of-done line with its evidence, transition and clear.
 * The person reads each step with `maia goal show`.
 */
test.describe("primitive: a parent gives its child a goal", () => {
  const nodeOf = useNode();

  test("the parent sets, shows, marks, pauses and clears the child's goal", async () => {
    const node = nodeOf();
    const parent = await startSession(node, "Plan the release");
    await settled(node, parent.turnId);
    const child = await spawnChild(parent, { title: "writer" });
    const sessionId = child.sessionId;
    const goalOf = async () => {
      const shown = await cli(node, ["goal", "show", sessionId]);
      return at(shown, "goal");
    };
    const revision = async () => textAt(await goalOf(), "revision");

    const set = await call(parent, "goal_set", {
      commandId: commandId(),
      dod: ["Notes drafted", "Notes reviewed"],
      sessionId,
      text: "Ship the release notes",
    });
    expect(at(set, "goal", "state")).toBe("active");
    expect(at(await goalOf(), "text")).toBe("Ship the release notes");

    const shown = await call(parent, "goal_show", { sessionId });
    expect(at(shown, "goal", "dod", 1, "text")).toBe("Notes reviewed");

    await call(parent, "goal_mark", {
      commandId: commandId(),
      evidence: "notes.md",
      expectedRevision: await revision(),
      line: 1,
      sessionId,
    });
    const marked = await goalOf();
    expect(at(marked, "dod", 0, "done", "evidence")).toBe("notes.md");
    expect(at(marked, "dod", 1, "done")).toBeNull();

    await call(parent, "goal_transition", {
      commandId: commandId(),
      expectedRevision: await revision(),
      sessionId,
      state: "paused",
    });
    expect(at(await goalOf(), "state")).toBe("paused");

    await call(parent, "goal_clear", {
      commandId: commandId(),
      expectedRevision: await revision(),
      sessionId,
    });
    expect(await goalOf()).toBeNull();
  });
});
