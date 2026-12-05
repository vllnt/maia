import { Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";

import { readSessionSearch, SEARCH_PAUSE, SEARCH_ROWS } from "./search";

const AT = "2026-11-23T08:00:00.000Z";

const payloadOf = (sent: Sent): Record<string, unknown> => {
  const payload: unknown = Reflect.get(JSON.parse(sent.body), "payload");
  if (typeof payload !== "object" || payload === null)
    throw new Error("The page sent no payload.");
  return Object.fromEntries(Object.entries(payload));
};

const MESSAGE_HIT = {
  at: AT,
  field: "message",
  projectId: "project_one",
  role: "user",
  sessionId: "session_1",
  snippet: { ranges: [{ end: 11, start: 4 }], text: "run rollout now" },
  turnId: "turn_1",
};
const TITLE_HIT = {
  at: AT,
  field: "title",
  projectId: "project_one",
  sessionId: "session_2",
  snippet: { ranges: [{ end: 6, start: 0 }], text: "Deploy" },
  title: "Deploy",
};

/** Moves the test clock on, with the fibers settled before and after. */
const pass = (duration: "100 millis" | "200 millis") =>
  TestClock.withLive(Effect.sleep("10 millis")).pipe(
    Effect.andThen(TestClock.adjust(duration)),
    Effect.andThen(TestClock.withLive(Effect.sleep("10 millis"))),
  );

/** The program of one typed query against a Node that answers `answer`, with the requests it sent and its exit once the pause passed. */
const searched = (
  text: string,
  answer: (sent: Sent) => Response,
  projectIds: readonly string[] = ["project_one"],
) => {
  const node = fakePage(answer);
  return Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        readSessionSearch(text, projectIds).pipe(
          Effect.provideService(Connection, makeConnection(node.platform)),
        ),
      );
      yield* pass("100 millis");
      const before = node.sent.length;
      yield* pass("200 millis");
      const exit = yield* Fiber.await(fiber);
      return { before, exit, sent: node.sent.map(payloadOf) };
    }).pipe(Effect.provide(TestClock.layer())),
  );
};

describe("the sidebar's search of what Sessions say", () => {
  it("waits out the pause before it asks the Node, so each typed letter sends no request", async () => {
    const { before, sent } = await searched("rollout", (request) =>
      succeeded(request, { items: [], method: "session.search" }),
    );
    expect(SEARCH_PAUSE).toBe("200 millis");
    expect(before).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it("asks session.search for the words in each Project the sidebar lists, one page each", async () => {
    const { sent } = await searched(
      "rollout node",
      (request) => succeeded(request, { items: [], method: "session.search" }),
      ["project_one", "project_two"],
    );
    expect(sent).toEqual([
      expect.objectContaining({
        method: "session.search",
        parameters: {
          limit: SEARCH_ROWS,
          projectId: "project_one",
          query: "rollout node",
        },
      }),
      expect.objectContaining({
        method: "session.search",
        parameters: {
          limit: SEARCH_ROWS,
          projectId: "project_two",
          query: "rollout node",
        },
      }),
    ]);
  });

  it("puts every Project's title hits before any message hit", async () => {
    const { exit } = await searched(
      "deploy",
      (request) => {
        const first = JSON.stringify(payloadOf(request).parameters).includes(
          "project_one",
        );
        return succeeded(request, {
          items: first
            ? [MESSAGE_HIT]
            : [{ ...TITLE_HIT, projectId: "project_two" }],
          method: "session.search",
        });
      },
      ["project_one", "project_two"],
    );
    expect(exit).toStrictEqual(
      Exit.succeed([
        { sessionId: "session_2", snippet: TITLE_HIT.snippet },
        { sessionId: "session_1", snippet: MESSAGE_HIT.snippet },
      ]),
    );
  });

  it("sends a pasted invisible character as a space, which the Node takes", async () => {
    const { sent } = await searched("deploy\u200Bnode\u00AD", (request) =>
      succeeded(request, { items: [], method: "session.search" }),
    );
    expect(sent[0]).toMatchObject({
      parameters: { query: "deploy node" },
    });
  });

  it("sends nothing and finds nothing without a Project to search", async () => {
    const { exit, sent } = await searched(
      "deploy",
      (request) => succeeded(request, { items: [], method: "session.search" }),
      [],
    );
    expect(sent).toEqual([]);
    expect(exit).toStrictEqual(Exit.succeed([]));
  });

  it("answers the hits of the Node, each with its Session and snippet, title hits too", async () => {
    const { exit } = await searched("deploy", (request) =>
      succeeded(request, {
        items: [MESSAGE_HIT, TITLE_HIT],
        method: "session.search",
      }),
    );
    expect(exit).toStrictEqual(
      Exit.succeed([
        { sessionId: "session_2", snippet: TITLE_HIT.snippet },
        { sessionId: "session_1", snippet: MESSAGE_HIT.snippet },
      ]),
    );
  });

  it("fails with the page's word for a Node that refuses the search", async () => {
    const { exit } = await searched("rollout", (request) =>
      failedWith(
        request,
        { code: "role_denied", message: "This role may not search." },
        403,
      ),
    );
    expect(exit).toStrictEqual(Exit.fail("denied"));
  });
});
