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
import {
  MESSAGE_HIT,
  pass,
  payloadOf,
  remote,
  searched,
  STUDIO_FOUND,
  STUDIO_HIT,
  TITLE_HIT,
} from "./testing/search-fixture";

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

/**
 * How far the clock runs to make a read give up on a Node that never
 * answers: a read waits 30.5 s for one. A real search read ends at 5 s,
 * because the SDK and the shell cut it. The fake fetch of a silent Node has
 * no such cut, so the wait alone ends the read.
 */
const PAST_THE_READ_WAIT = "31 seconds";

/**
 * A search from the page's own Node with the host's other Nodes: each
 * other Node answers through its own fake page, by its name in `answers`;
 * one with none never answers. The page's own Node answers through `own`, or
 * never: "silent" runs the clock 12 s, past the fleet deadline, and "silent
 * past the read wait" runs it past the wait of a read.
 */
const searchedAcross = (
  others: "list fails" | readonly NodeEntry[],
  answers: Readonly<Record<string, (sent: Sent) => Response>>,
  own: "silent" | "silent past the read wait" | ((sent: Sent) => Response) = (
    request,
  ) => succeeded(request, { items: [], method: "session.search" }),
) => {
  const silent = typeof own === "string";
  const runClock =
    own === "silent past the read wait" ? PAST_THE_READ_WAIT : "12 seconds";
  const local = fakePage(silent ? refused : own);
  // A Node that never answers: its fetch never settles.
  const platform = silent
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
    runOn: (entry, read) => {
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
      yield* TestClock.adjust(runClock);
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
      "silent past the read wait",
    );
    expect(exit).toStrictEqual(Exit.fail("offline"));
  });
});
