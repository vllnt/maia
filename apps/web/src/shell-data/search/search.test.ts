import { Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import {
  Connection,
  FAULT_MESSAGES,
  LOCAL_SHELL_NODE,
  makeConnection,
  type NodeEntry,
} from "../../connection";
import type { NodeChoice } from "../../host";
import {
  failedWith,
  fakePage,
  refused,
  type Sent,
  succeeded,
} from "../../testing/fake-page";

import {
  NOT_READY,
  OTHER_NODES,
  readSessionSearch,
  SEARCH_PAUSE,
  SEARCH_ROWS,
} from "./search";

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
      Exit.succeed({
        hits: [
          { sessionId: "session_2", snippet: TITLE_HIT.snippet },
          { sessionId: "session_1", snippet: MESSAGE_HIT.snippet },
        ],
        silent: [],
      }),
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
    expect(exit).toStrictEqual(Exit.succeed({ hits: [], silent: [] }));
  });

  it("answers the hits of the Node, each with its Session and snippet, title hits too", async () => {
    const { exit } = await searched("deploy", (request) =>
      succeeded(request, {
        items: [MESSAGE_HIT, TITLE_HIT],
        method: "session.search",
      }),
    );
    expect(exit).toStrictEqual(
      Exit.succeed({
        hits: [
          { sessionId: "session_2", snippet: TITLE_HIT.snippet },
          { sessionId: "session_1", snippet: MESSAGE_HIT.snippet },
        ],
        silent: [],
      }),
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

/** A Node the host's registry lists, as the shell names it. */
const remote = (name: string, reachable = true): NodeEntry => ({
  key: `remote:${name}`,
  label: name,
  live: false,
  reachable,
  route: { kind: "shell", target: `remote:${name}` },
});

const STUDIO_HIT = {
  ...TITLE_HIT,
  projectId: "project_b",
  sessionId: "session_b",
  snippet: { ranges: [{ end: 5, start: 0 }], text: "lemur only on b" },
  title: "lemur only on b",
};

const STUDIO_FOUND = {
  node: { key: "remote:studio", label: "studio" },
  sessionId: "session_b",
  snippet: STUDIO_HIT.snippet,
  title: "lemur only on b",
};

/**
 * A search from the page's own Node with the host's other Nodes: each
 * other Node answers through its own fake page, by its name in `answers`;
 * one with none never answers, and the clock runs past the fleet deadline.
 */
const searchedAcross = (
  others: "list fails" | readonly NodeEntry[],
  answers: Readonly<Record<string, (sent: Sent) => Response>>,
  own: "silent" | ((sent: Sent) => Response) = (request) =>
    succeeded(request, { items: [], method: "session.search" }),
) => {
  const local = fakePage(own === "silent" ? refused : own);
  // A Node that never answers: its fetch never settles.
  const platform =
    own === "silent"
      ? {
          ...local.platform,
          fetch: () =>
            new Promise<Response>(() => {
              // Never settles.
            }),
        }
      : local.platform;
  const pages = Object.fromEntries(
    Object.entries(answers).map(([key, answer]) => [key, fakePage(answer)]),
  );
  const choice: NodeChoice = {
    current: LOCAL_SHELL_NODE,
    list:
      others === "list fails"
        ? Effect.fail("offline")
        : Effect.succeed([LOCAL_SHELL_NODE, ...others]),
    readOn: (entry, read) => {
      const page = pages[entry.label];
      return page === undefined
        ? Effect.never
        : Effect.provideService(
            read,
            Connection,
            makeConnection(page.platform),
          );
    },
    select: () => {
      // The search never picks a Node.
    },
  };
  return Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        readSessionSearch("lemur", ["project_one"], choice).pipe(
          Effect.provideService(Connection, makeConnection(platform)),
        ),
      );
      yield* pass("200 millis");
      yield* TestClock.adjust("12 seconds");
      yield* TestClock.withLive(Effect.sleep("10 millis"));
      const exit = yield* Fiber.await(fiber);
      return {
        exit,
        sent: Object.fromEntries(
          Object.entries(pages).map(([key, page]) => [
            key,
            page.sent.map(payloadOf),
          ]),
        ),
      };
    }).pipe(Effect.provide(TestClock.layer())),
  );
};

describe("the search across every Node the host reaches", () => {
  it("searches each other Node whole and labels each of its hits with the Node and the Session's title", async () => {
    const { exit, sent } = await searchedAcross([remote("studio")], {
      studio: (request) =>
        succeeded(request, { items: [STUDIO_HIT], method: "session.search" }),
    });
    expect(sent.studio).toEqual([
      expect.objectContaining({
        method: "session.search",
        parameters: { limit: SEARCH_ROWS, query: "lemur" },
      }),
    ]);
    expect(exit).toStrictEqual(
      Exit.succeed({
        hits: [
          {
            node: { key: "remote:studio", label: "studio" },
            sessionId: "session_b",
            snippet: STUDIO_HIT.snippet,
            title: "lemur only on b",
          },
        ],
        silent: [],
      }),
    );
  });

  it("gives a Node that did not answer within 12 s, refused, or is not ready a row of its own, beside the hits of the rest", async () => {
    const { exit, sent } = await searchedAcross(
      [
        remote("studio"),
        remote("silent"),
        remote("locked"),
        remote("asleep", false),
      ],
      {
        asleep: (request) =>
          succeeded(request, { items: [], method: "session.search" }),
        locked: (request) =>
          failedWith(
            request,
            { code: "role_denied", message: "This role may not search." },
            403,
          ),
        studio: (request) =>
          succeeded(request, {
            items: [STUDIO_HIT],
            method: "session.search",
          }),
      },
    );
    expect(sent.asleep).toEqual([]);
    expect(exit).toStrictEqual(
      Exit.succeed({
        hits: [
          {
            node: { key: "remote:studio", label: "studio" },
            sessionId: "session_b",
            snippet: STUDIO_HIT.snippet,
            title: "lemur only on b",
          },
        ],
        silent: [
          {
            key: "remote:silent",
            label: "silent",
            reason: FAULT_MESSAGES.offline,
          },
          {
            key: "remote:locked",
            label: "locked",
            reason: FAULT_MESSAGES.denied,
          },
          { key: "remote:asleep", label: "asleep", reason: NOT_READY },
        ],
      }),
    );
  });

  it("gives the page's own Node that refuses a row like any other Node's, and still shows the other Nodes' hits", async () => {
    const { exit } = await searchedAcross(
      [remote("studio")],
      {
        studio: (request) =>
          succeeded(request, {
            items: [STUDIO_HIT],
            method: "session.search",
          }),
      },
      (request) =>
        failedWith(
          request,
          { code: "role_denied", message: "This role may not search." },
          403,
        ),
    );
    expect(exit).toStrictEqual(
      Exit.succeed({
        hits: [STUDIO_FOUND],
        silent: [
          {
            key: LOCAL_SHELL_NODE.key,
            label: LOCAL_SHELL_NODE.label,
            reason: FAULT_MESSAGES.denied,
          },
        ],
      }),
    );
  });

  it("names the other Nodes in one row when their list does not load, beside the page's own hits", async () => {
    const { exit } = await searchedAcross("list fails", {});
    expect(exit).toStrictEqual(
      Exit.succeed({
        hits: [],
        silent: [{ ...OTHER_NODES, reason: FAULT_MESSAGES.offline }],
      }),
    );
  });

  it("gives the page's own Node that misses the 12 s a row, so one slow Node never fails the search", async () => {
    const { exit } = await searchedAcross(
      [remote("studio")],
      {
        studio: (request) =>
          succeeded(request, { items: [STUDIO_HIT], method: "session.search" }),
      },
      "silent",
    );
    expect(exit).toStrictEqual(
      Exit.succeed({
        hits: [STUDIO_FOUND],
        silent: [
          {
            key: LOCAL_SHELL_NODE.key,
            label: LOCAL_SHELL_NODE.label,
            reason: FAULT_MESSAGES.offline,
          },
        ],
      }),
    );
  });

  it("fails as before when the page's own Node is the only Node to ask and does not answer, with no row for it", async () => {
    const { exit } = await searchedAcross(
      [remote("asleep", false)],
      {},
      "silent",
    );
    expect(exit).toStrictEqual(Exit.fail("offline"));
  });
});
