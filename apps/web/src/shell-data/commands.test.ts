import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../connection";
import { failedWith, fakePage } from "../testing/fake-page";

import { startGoal } from "./commands";

describe("startGoal", () => {
  it("claims the task at its revision for the longest lease first, and starts no Session when the Node refuses the claim", async () => {
    // A stale revision, not a 401: a 401 also makes the page check its session (`node.status`).
    const page = fakePage((sent) =>
      failedWith(sent, {
        code: "storage_conflict",
        message: "The task changed since revision 4.",
      }),
    );
    const layer = Layer.succeed(Connection, makeConnection(page.platform));
    const failure = await Effect.runPromise(
      startGoal({
        projectId: "project_one",
        revision: "4",
        taskId: "task_one",
        text: "Ship the release notes",
      }).pipe(Effect.flip, Effect.provide(layer)),
    );
    expect(failure.text).not.toBe("");
    expect(page.sent).toHaveLength(1);
    expect(page.sent[0]?.body).toContain('"method":"board.task.claim"');
    expect(page.sent[0]?.body).toContain('"expectedRevision":"4"');
    expect(page.sent[0]?.body).toContain('"leaseSeconds":3600');
  });
});
