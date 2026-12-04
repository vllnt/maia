import { expect, test } from "@playwright/test";

import {
  at,
  cli,
  runChild,
  sessionOf,
  settled,
  spawnChild,
  startSession,
  useNode,
} from "./primitives.ts";

/**
 * A person's Session spawns a child (D-480): the person's Session is an
 * orchestrator, the child it creates through its own `session_create` tool
 * is one too and wakes its parent, and the child creates a child of its
 * own, within the Project guard's default depth of 4.
 */
test.describe("primitive: a person's Session spawns a child", () => {
  const nodeOf = useNode();

  test("an orchestrator parent creates and runs an orchestrator child, which creates a grandchild", async () => {
    const node = nodeOf();
    const guard = await cli(node, [
      "project",
      "guard",
      "show",
      node.seeded.web.projectId,
    ]);
    expect(at(guard, "guard", "limits", "maxDepth")).toBe(4);

    const parent = await startSession(node, "Call: context_show {}");
    const first = await settled(node, parent.turnId);
    expect(first.reply).toContain('"role":"orchestrator"');

    const child = await spawnChild(parent, { title: "child" });
    expect(at(child.record, "parentSessionId")).toBe(parent.sessionId);
    expect(at(child.record, "wakeOnChildSettle")).toBe(true);

    const childTurn = await runChild(parent, child, "Call: context_show {}");
    const { reply } = await settled(node, childTurn);
    expect(reply).toContain('"role":"orchestrator"');
    expect(reply).toContain(`"principal":{"id":"${child.sessionId}"`);

    const grandchild = await spawnChild(child, { title: "grandchild" });
    expect(at(grandchild.record, "parentSessionId")).toBe(child.sessionId);
    const shown = await sessionOf(grandchild);
    expect(at(shown, "parentSessionId")).toBe(child.sessionId);
  });
});
