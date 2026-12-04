import { expect, test } from "@playwright/test";

import { at, cli, send, settled, startSession, useNode } from "./primitives.ts";

/**
 * A message to a running Session queues or steers (D-357, D-437): a
 * queued message waits behind the running turn, and `--now` hands its
 * words to the running turn, which ends with them; then the queued one
 * runs. The stand-in holds a `Hold:` turn open until a steer ends it.
 */
test.describe("primitive: steer and queue a message to a running Session", () => {
  const nodeOf = useNode();

  test("a queued message waits behind the running turn, and --now steers that turn", async () => {
    const node = nodeOf();
    const session = await startSession(node, "Hold: long task");
    const { sessionId, turnId } = session;
    const stateOf = async () => {
      const shown = await cli(node, ["session", "turn", "show", turnId]);
      return at(shown, "turn", "state");
    };
    await expect
      .poll(stateOf, { message: "the held turn running" })
      .toBe("running");

    const queued = await send(session, "queued after the hold");
    const queue = await cli(node, ["session", "turn", "queue", sessionId]);
    expect(at(queue, "activeTurn", "id")).toBe(turnId);
    expect(at(queue, "queue", 0, "id")).toBe(queued);

    expect(await send(session, "change of plan", "--now")).toBe(turnId);
    expect(await settled(node, turnId)).toEqual({
      reply: "Steered: change of plan",
      state: "completed",
    });
    expect(await settled(node, queued)).toEqual({
      reply: "Heard: queued after the hold",
      state: "completed",
    });
  });
});
