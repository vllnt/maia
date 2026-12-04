import { expect, test } from "@playwright/test";

import {
  at,
  cli,
  historyOf,
  revisionOf,
  runChild,
  say,
  sessionOf,
  settled,
  spawnChild,
  startSession,
  useNode,
} from "./primitives.ts";

/**
 * A person stops, resumes and archives a parent's child, each at the
 * child's current revision, then reads its history: the turns from
 * before the stop and after the resume, in order.
 */
test.describe("primitive: stop, resume and archive a child, then read its history", () => {
  const nodeOf = useNode();

  test("the child stops, resumes and answers, archives, and its history holds both turns", async () => {
    const node = nodeOf();
    const parent = await startSession(node, "Lead the work");
    await settled(node, parent.turnId);
    const child = await spawnChild(parent, { title: "worker" });
    const before = await runChild(parent, child, "before the stop");
    const first = await settled(node, before);
    expect(first.reply).toBe("Heard: before the stop");

    /** `maia session <verb> <child> --expected-revision <its revision>`: the child after it. */
    const change = async (verb: "archive" | "resume" | "stop") => {
      await cli(node, [
        "session",
        verb,
        child.sessionId,
        "--expected-revision",
        await revisionOf(child),
      ]);
      return sessionOf(child);
    };

    expect(at(await change("stop"), "state")).toBe("stopped");
    expect(at(await change("resume"), "state")).toBe("running");
    expect(await say(child, "after the resume")).toContain("after the resume");
    expect(at(await change("archive"), "status")).toBe("ended");

    const history = await historyOf(child);
    const stopped = history.indexOf("user: before the stop");
    const resumed = history.findIndex(
      (message) =>
        message.startsWith("user: ") && message.includes("after the resume"),
    );
    expect(stopped, history.join("\n")).toBeGreaterThanOrEqual(0);
    expect(resumed, history.join("\n")).toBeGreaterThan(stopped);
  });
});
