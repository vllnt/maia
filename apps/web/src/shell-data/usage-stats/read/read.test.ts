import { EXECUTOR_IDS, type SessionEvent } from "@maiaos/sdk";
import { Effect, Exit, Layer, Option } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../../connection";
import {
  failedWith,
  fakePage,
  refused,
  type Sent,
  succeeded,
} from "../../../testing/fake-page";
import { sessionOf } from "../../../testing/session-fixtures";
import { eventsOf, usageOf } from "../testing/events";

import {
  makeUsageCache,
  MAX_EVENTS,
  readSessionsUsage,
  readSessionUsage,
  SESSION_SET_BOUND,
  type UsageCache,
  type UsageSession,
} from "./read";

const SESSION = sessionOf({
  executor: { connectionId: "connection_one", kind: EXECUTOR_IDS.codex },
});

const EVENTS = eventsOf(SESSION.id, [
  {
    at: "2026-11-23T08:00:00.000Z",
    end: "completed",
    turnId: "turn_a",
    usage: usageOf(100, 20),
  },
  {
    at: "2026-11-23T09:00:00.000Z",
    end: "completed",
    turnId: "turn_b",
    usage: usageOf(300, 40),
  },
]);

const eventsPage = (
  items: readonly unknown[],
  fields: {
    readonly nextSessionCursor?: string;
    readonly oldestRetainedCursor?: string;
  } = {},
) => ({
  headSessionCursor: "8",
  items,
  method: "session.events.list",
  sessionId: SESSION.id,
  ...fields,
});

const HISTORY = {
  executor: "codex-cli",
  messages: [
    { index: 0, role: "user", text: "Fix it", truncated: false },
    {
      index: 1,
      role: "tool",
      text: "ls",
      toolName: "command",
      truncated: false,
    },
    {
      index: 2,
      role: "tool",
      text: "",
      toolName: "web_search",
      truncated: false,
    },
  ],
  method: "session.history.read",
  nativeId: "native_one",
  offset: 0,
};

const isEvents = ({ body }: Sent) => body.includes("session.events.list");
const isHistory = ({ body }: Sent) => body.includes("session.history.read");

/** A fake Node and a runner of usage programs against it, sharing one cache. */
const nodeOf = (
  answer: (sent: Sent) => Response,
  cache: UsageCache = makeUsageCache(),
) => {
  const page = fakePage(answer);
  const connection = makeConnection(page.platform);
  const layer = Layer.succeed(Connection, connection);
  return {
    cache,
    page,
    // Each run is a poll (`POLL_EVERY`, 15 s), past the life of a shared answer (2 s).
    run: (session: UsageSession = SESSION) =>
      Effect.runPromiseExit(
        connection.forgetReads.pipe(
          Effect.andThen(readSessionUsage(cache, session)),
          Effect.provide(layer),
        ),
      ),
    /** A run within the life of a shared answer, as when another view read the same history a moment before. */
    runSoon: () =>
      Effect.runPromiseExit(
        readSessionUsage(cache, SESSION).pipe(Effect.provide(layer)),
      ),
  };
};

const valueOf = <TValue>(exit: Exit.Exit<TValue, unknown>): TValue => {
  if (!Exit.isSuccess(exit)) throw new Error("the read failed");
  return exit.value;
};

describe("reading a Session's usage", () => {
  it("follows the event pages and counts the history's tool steps", async () => {
    const node = nodeOf((sent) => {
      if (!isEvents(sent)) return succeeded(sent, HISTORY);
      return sent.body.includes('"afterSessionCursor":"0"')
        ? succeeded(
            sent,
            eventsPage(EVENTS.slice(0, 4), { nextSessionCursor: "4" }),
          )
        : succeeded(sent, eventsPage(EVENTS.slice(4)));
    });
    const usage = valueOf(await node.run());
    expect(usage.complete).toBe(true);
    expect(usage.tokens.total).toBe(460);
    expect(usage.turns.map(({ turnId }) => turnId)).toEqual([
      "turn_a",
      "turn_b",
    ]);
    expect(usage.tools).toEqual(
      new Map([
        ["command", 1],
        ["web_search", 1],
      ]),
    );
    expect(node.page.sent.filter(isEvents)).toHaveLength(2);
  });

  it("asks a refresh only for the events after the last one it holds, and keeps the history while nothing happens", async () => {
    let served: readonly SessionEvent[] = EVENTS.slice(0, 4);
    const node = nodeOf((sent) => {
      if (!isEvents(sent)) return succeeded(sent, HISTORY);
      const after = Number(
        /"afterSessionCursor":"(\d+)"/u.exec(sent.body)?.[1],
      );
      return succeeded(
        sent,
        eventsPage(
          served.filter(({ sessionCursor }) => Number(sessionCursor) > after),
        ),
      );
    });
    expect(valueOf(await node.run()).tokens.total).toBe(120);
    served = EVENTS;
    const later = valueOf(await node.run());
    expect(later.tokens.total).toBe(460);
    await node.run();
    expect(
      node.page.sent
        .filter(isEvents)
        .map(({ body }) => /"afterSessionCursor":"(\d+)"/u.exec(body)?.[1]),
    ).toEqual(["0", "4", "8"]);
    // Read at the start, again after turn_b settled, and not while nothing happened.
    expect(node.page.sent.filter(isHistory)).toHaveLength(2);
  });

  it("reads the history again once the events show the latest turn moved on, and while it runs", async () => {
    const running = eventsOf(SESSION.id, [
      { at: "2026-11-23T10:00:00.000Z", end: "open", turnId: "turn_c" },
    ]).map((event, index) => ({ ...event, sessionCursor: String(9 + index) }));
    let served: readonly unknown[] = EVENTS;
    const node = nodeOf((sent) =>
      succeeded(sent, isEvents(sent) ? eventsPage(served) : HISTORY),
    );
    await node.run();
    served = running;
    await node.run();
    served = [];
    await node.run();
    expect(node.page.sent.filter(isHistory)).toHaveLength(3);
  });

  it("asks the Node for the history once the latest turn settles, not for an answer read before it did", async () => {
    const running = eventsOf(SESSION.id, [
      { at: "2026-11-23T10:00:00.000Z", end: "open", turnId: "turn_c" },
    ]);
    const settled = eventsOf(SESSION.id, [
      {
        at: "2026-11-23T10:00:00.000Z",
        end: "completed",
        turnId: "turn_c",
        usage: usageOf(10, 5),
      },
    ]);
    let served: readonly unknown[] = running;
    const node = nodeOf((sent) =>
      succeeded(sent, isEvents(sent) ? eventsPage(served) : HISTORY),
    );
    await node.run();
    served = settled;
    await node.runSoon();
    expect(node.page.sent.filter(isHistory)).toHaveLength(2);
  });

  it("marks the figures a floor when a prune removed events", async () => {
    const node = nodeOf((sent) =>
      isEvents(sent)
        ? succeeded(sent, eventsPage(EVENTS, { oldestRetainedCursor: "3" }))
        : succeeded(sent, HISTORY),
    );
    expect(valueOf(await node.run()).complete).toBe(false);
  });

  it("stops at the event bound and marks the figures a floor", async () => {
    let cursor = 0;
    const node = nodeOf((sent) => {
      if (!isEvents(sent)) return succeeded(sent, HISTORY);
      const items = Array.from({ length: 32 }, () => ({
        ...EVENTS[0],
        sessionCursor: String((cursor += 1)),
      }));
      return succeeded(
        sent,
        eventsPage(items, { nextSessionCursor: String(cursor) }),
      );
    });
    expect(valueOf(await node.run()).complete).toBe(false);
    expect(node.page.sent.filter(isEvents)).toHaveLength(MAX_EVENTS / 32);
  });

  it("reads no history for a Session that has not run, and has no tool steps", async () => {
    const node = nodeOf((sent) => succeeded(sent, eventsPage([])));
    expect(valueOf(await node.run(sessionOf())).tools.size).toBe(0);
    expect(node.page.sent.some(isHistory)).toBe(false);
  });

  it("takes a history the Node lacks as no tool steps, not missing figures", async () => {
    const node = nodeOf((sent) =>
      isEvents(sent)
        ? succeeded(sent, eventsPage(EVENTS))
        : failedWith(
            sent,
            { code: "resource_not_found", message: "No native session yet." },
            404,
          ),
    );
    expect(valueOf(await node.run()).complete).toBe(true);
  });

  it("keeps the tokens but marks the figures a floor when the history read is refused, and tries again", async () => {
    const node = nodeOf((sent) =>
      isEvents(sent) ? succeeded(sent, eventsPage(EVENTS)) : refused(sent),
    );
    const usage = valueOf(await node.run());
    expect(usage.tokens.total).toBe(460);
    expect(usage.complete).toBe(false);
    await node.run();
    expect(node.page.sent.filter(isHistory)).toHaveLength(2);
  });

  it("fails with the fault when the Node refuses the events", async () => {
    const node = nodeOf((sent) => refused(sent));
    expect(Exit.isFailure(await node.run())).toBe(true);
  });
});

const readSet = (count: number, listed = true) => {
  const page = fakePage((sent) =>
    succeeded(sent, isEvents(sent) ? eventsPage([]) : HISTORY),
  );
  const sessions = Array.from({ length: count }, (_, index) =>
    sessionOf({ id: `session_${String(index)}` }),
  );
  return {
    page,
    usage: Effect.runPromise(
      readSessionsUsage(makeUsageCache(), sessions, listed).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    ),
  };
};

describe("reading the usage of a set of Sessions", () => {
  it("reads each Session of a set within the bound", async () => {
    const { page, usage } = readSet(SESSION_SET_BOUND);
    expect(Option.getOrThrow(await usage)).toHaveLength(SESSION_SET_BOUND);
    expect(page.sent.filter(isEvents)).toHaveLength(SESSION_SET_BOUND);
  });

  it("reads nothing and gives no figures past the bound", async () => {
    const { page, usage } = readSet(SESSION_SET_BOUND + 1);
    expect(Option.isNone(await usage)).toBe(true);
    expect(page.sent).toHaveLength(0);
  });

  it("gives no figures when the list is not the whole set", async () => {
    const { page, usage } = readSet(2, false);
    expect(Option.isNone(await usage)).toBe(true);
    expect(page.sent).toHaveLength(0);
  });
});
