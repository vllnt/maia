import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import { failedWith, fakePage, refused } from "../../testing/fake-page";

import { readRequests, respondTo } from "./programs";

const DIGEST = `sha256:${"a".repeat(64)}`;

const layerOf = (page: ReturnType<typeof fakePage>) =>
  Layer.succeed(Connection, makeConnection(page.platform));

describe("readRequests", () => {
  it("reads each request side by side, and gives one the Node refuses its words instead of failing the rest", async () => {
    // A refused read, not a 401: a 401 also makes the page check its session (`node.status`).
    const page = fakePage((sent) =>
      failedWith(
        sent,
        { code: "resource_not_found", message: "No such approval." },
        404,
      ),
    );
    const reads = await Effect.runPromise(
      readRequests(["approval_one", "approval_two"]).pipe(
        Effect.provide(layerOf(page)),
      ),
    );
    expect([...reads.keys()]).toEqual(["approval_one", "approval_two"]);
    expect(reads.get("approval_one")).toMatchObject({ status: "unreadable" });
    expect(page.sent.map(({ body }) => body)).toEqual([
      expect.stringContaining('"method":"approval.show"'),
      expect.stringContaining('"method":"approval.show"'),
    ]);
  });
});

describe("respondTo", () => {
  it("sends the decision bound to the digest the person read, and fails with the Node's words", async () => {
    const page = fakePage(refused);
    const failure = await Effect.runPromise(
      respondTo(
        "approval_one",
        { digest: DIGEST },
        {
          forSession: true,
          kind: "approve",
        },
      ).pipe(Effect.flip, Effect.provide(layerOf(page))),
    );
    expect(failure.text).not.toBe("");
    const [sent] = page.sent;
    expect(sent?.body).toContain('"method":"approval.respond"');
    expect(sent?.body).toContain(`"requestDigest":"${DIGEST}"`);
    expect(sent?.body).toContain('"decision":"approve_for_session"');
  });
});
