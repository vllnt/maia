import { expect, test } from "@playwright/test";

import {
  type Actor,
  answerAtTerminal,
  at,
  cli,
  expectWake,
  runChild,
  sendToChild,
  settled,
  spawnChild,
  startSession,
  textAt,
  useNode,
} from "./primitives.ts";

/** The open question item the child's turn holds, once the Node lists it. */
const questionOf = async ({ node, sessionId }: Actor): Promise<unknown> => {
  const open = async (): Promise<unknown> => {
    const listed = await cli(node, [
      "inbox",
      "list",
      "--state",
      "open",
      "--limit",
      "50",
    ]);
    const items = at(listed, "items");
    const questions: readonly unknown[] = Array.isArray(items)
      ? items.filter(
          (item: unknown) =>
            at(item, "kind") === "question" &&
            at(item, "sessionId") === sessionId,
        )
      : [];
    return questions[0];
  };
  await expect
    .poll(open, { message: "the child's question in the inbox" })
    .toBeDefined();
  return open();
};

/**
 * The Node wakes a parent (SELF-3): with a turn naming the child and its
 * settled turn when a turn of the child ends, and naming the question
 * when the child asks a person. The person answers both questions with
 * `maia inbox answer --answers`, and the child gets the answers. A Session
 * needs a worktree to ask a person, so parent and child both code.
 */
test.describe("primitive: a parent wakes when its child settles or asks", () => {
  const nodeOf = useNode();

  test("the parent wakes on the child's settled turn and on its 2 questions, which the person answers", async () => {
    const node = nodeOf();
    const parent = await startSession(node, "Lead the release", {
      coding: true,
    });
    await settled(node, parent.turnId);
    const child = await spawnChild(parent, {
      coding: true,
      title: "release worker",
    });

    const report = await runChild(parent, child, "Report in");
    const reported = await settled(node, report);
    expect(reported.state).toBe("completed");
    await expectWake(parent, [
      "A turn of a child Session ended.",
      `Child Session: ${child.sessionId}`,
      `Turn: ${report}`,
      "State: completed",
    ]);

    const asking = await sendToChild(
      parent,
      child,
      "Ask twice: release choices",
    );
    const question = await questionOf(child);
    await expectWake(parent, [
      "A child Session asks a question.",
      `Child Session: ${child.sessionId}`,
      `Question: ${textAt(question, "approvalId")}`,
    ]);

    await answerAtTerminal(node, textAt(question, "itemId"), [
      ["SQLite"],
      ["Tests"],
    ]);
    expect(await settled(node, asking)).toEqual({
      reply: "Answered: SQLite | Tests",
      state: "completed",
    });
  });
});
