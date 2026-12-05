import { expect, test } from "@playwright/test";

import {
  at,
  call,
  cli,
  commandId,
  runChild,
  settled,
  spawnChild,
  startSession,
  textAt,
  useNode,
} from "./primitives.ts";

/**
 * A parent gives its child a goal through its own goal tools: set, show,
 * mark a definition-of-done line with its evidence, update the lines as the
 * next version, read the history, transition and clear. The person reads
 * each step with `maia goal show`.
 */
test.describe("primitive: a parent gives its child a goal", () => {
  const nodeOf = useNode();

  test("the parent sets, shows, marks, updates, pauses and clears the child's goal", async () => {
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
      dod: [
        { run: "test -s notes.md", text: "Notes drafted" },
        { text: "Notes reviewed" },
      ],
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

    // An update is the next version; the marked line keeps its mark.
    await call(parent, "goal_update", {
      commandId: commandId(),
      dod: [
        { run: "test -s notes.md", text: "Notes drafted" },
        { text: "Notes reviewed" },
        { run: "grep -q Release notes.md", text: "Notes name the release" },
      ],
      expectedRevision: await revision(),
      sessionId,
    });
    const history = await call(parent, "goal_show", { history: 4, sessionId });
    expect(at(history, "goal", "version")).toBe(2);
    expect(at(history, "goal", "dod", 0, "done", "evidence")).toBe("notes.md");
    expect(at(history, "history", 0, "version")).toBe(2);
    expect(at(history, "history", 1, "version")).toBe(1);
    expect(at(history, "history", 0, "dod", 2, "run")).toBe(
      "grep -q Release notes.md",
    );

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

  test("the parent gives the child its goal as it creates it, and the child's first turn starts with it", async () => {
    const node = nodeOf();
    const parent = await startSession(node, "Plan the docs");
    await settled(node, parent.turnId);
    const child = await spawnChild(parent, {
      goal: {
        dod: [{ run: "test -s docs.md", text: "Docs drafted" }],
        text: "Write the docs",
      },
      title: "docs writer",
    });
    const shown = await call(parent, "goal_show", {
      history: 2,
      sessionId: child.sessionId,
    });
    expect(at(shown, "goal", "version")).toBe(1);
    expect(at(shown, "history", 0, "dod", 0, "run")).toBe("test -s docs.md");
    const { reply } = await settled(
      node,
      await runChild(parent, child, "Start."),
    );
    expect(reply).toContain('<maia-goal revision="1" version="1">');
    expect(reply).toContain("1. [ ] Docs drafted Check: `test -s docs.md`");
  });
});
