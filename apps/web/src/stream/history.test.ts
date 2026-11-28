import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../testing/fake-page";

import {
  makeHeldHistories,
  PAGE_SIZE,
  readEarlier,
  readNewest,
  TAIL,
} from "./history";
import { readStream } from "./read";

type Request = { readonly limit: number; readonly offset: number };

/**
 * A Node holding `length()` history messages, paged oldest first as the Node
 * pages them: `limit` from `offset`, and `nextOffset` while more follow.
 */
const historyNode = (length: () => number) => {
  const reads: Request[] = [];
  const answer = (sent: Sent): Response => {
    const body: unknown = JSON.parse(sent.body);
    const payload: unknown = Reflect.get(new Object(body), "payload");
    const method: unknown = Reflect.get(new Object(payload), "method");
    if (method === "turn.queue.list")
      return succeeded(sent, {
        method: "turn.queue.list",
        queue: [],
        sessionId: "session_one",
      });
    const parameters = new Object(
      Reflect.get(new Object(payload), "parameters"),
    );
    const offset = Number(Reflect.get(parameters, "offset") ?? 0);
    const limit = Number(Reflect.get(parameters, "limit"));
    reads.push({ limit, offset });
    const end = Math.min(length(), offset + limit);
    const messages = Array.from(
      { length: Math.max(0, end - offset) },
      (_, at) => ({
        index: offset + at,
        role: (offset + at) % 2 === 0 ? "user" : "assistant",
        text: `Message ${String(offset + at)}`,
        truncated: false,
      }),
    );
    return succeeded(sent, {
      executor: "codex-cli",
      messages,
      method: "session.history.read",
      nativeId: "native_one",
      ...(offset + limit < length() ? { nextOffset: offset + limit } : {}),
      offset,
    });
  };
  const page = fakePage(answer);
  const connection = makeConnection(page.platform);
  const layer = Layer.succeed(Connection, connection);
  const run = <TValue, TError>(
    program: Effect.Effect<TValue, TError, Connection>,
  ) => Effect.runPromise(program.pipe(Effect.provide(layer)));
  /** The moment the page's read gate holds an answer for, passed: the next read asks the Node. */
  const later = () => Effect.runPromise(connection.forgetReads);
  return { later, reads, run };
};

const indexes = (messages: readonly { readonly index: number }[]) =>
  messages.map(({ index }) => index);

describe("the newest messages of a Session", () => {
  it("reads a short history in one request", async () => {
    const node = historyNode(() => 30);
    const messages = await node.run(readNewest("session_one"));
    expect(indexes(messages)).toStrictEqual(
      indexes(Array.from({ length: 30 }, (_, index) => ({ index }))),
    );
    expect(node.reads).toHaveLength(1);
  });

  it("shows the newest messages of a long history, not its oldest, in a few requests", async () => {
    const node = historyNode(() => 1234);
    const messages = await node.run(readNewest("session_one"));
    expect(messages).toHaveLength(TAIL);
    expect(messages.at(0)?.index).toBe(1234 - TAIL);
    expect(messages.at(-1)?.index).toBe(1233);
    expect(node.reads.every(({ limit }) => limit === PAGE_SIZE)).toBe(true);
    expect(node.reads.length).toBeLessThanOrEqual(14);
  });

  it("asks only for what came after the held messages on the next read", async () => {
    let length = 1234;
    const node = historyNode(() => length);
    const held = makeHeldHistories();
    await node.run(readNewest("session_one", held));
    const first = node.reads.length;
    await node.later();
    const same = await node.run(readNewest("session_one", held));
    expect(node.reads.slice(first)).toStrictEqual([
      { limit: PAGE_SIZE, offset: 1233 },
    ]);
    expect(same.at(-1)?.index).toBe(1233);
    length = 1240;
    await node.later();
    const grown = await node.run(readNewest("session_one", held));
    expect(grown.at(-1)?.index).toBe(1239);
    expect(grown).toHaveLength(TAIL + 6);
    expect(new Set(indexes(grown)).size).toBe(grown.length);
  });

  it("reads the tail again when the history got shorter under the page", async () => {
    let length = 300;
    const node = historyNode(() => length);
    const held = makeHeldHistories();
    await node.run(readNewest("session_one", held));
    length = 10;
    await node.later();
    const messages = await node.run(readNewest("session_one", held));
    expect(indexes(messages)).toStrictEqual(
      indexes(Array.from({ length: 10 }, (_, index) => ({ index }))),
    );
  });

  it("loads older messages on request, before the held ones", async () => {
    const node = historyNode(() => 1234);
    const held = makeHeldHistories();
    await node.run(readNewest("session_one", held));
    const messages = await node.run(readEarlier("session_one", held));
    expect(messages.at(0)?.index).toBe(1234 - 2 * TAIL);
    expect(messages.at(-1)?.index).toBe(1233);
    expect(new Set(indexes(messages)).size).toBe(messages.length);
  });
});

/** The Node's answer when its request slots are full: it frees within moments. */
const REQUEST_SLOTS_FULL = {
  code: "saturated",
  message: "Busy.",
  saturation: "admission",
} as const;

describe("a stream read while the Node is busy", () => {
  it("fails as busy, so the page keeps the transcript it shows instead of an empty one", async () => {
    const page = fakePage((sent) =>
      sent.body.includes("turn.queue.list")
        ? succeeded(sent, {
            method: "turn.queue.list",
            queue: [],
            sessionId: "session_one",
          })
        : failedWith(sent, REQUEST_SLOTS_FULL, 429),
    );
    const failure = await Effect.runPromise(
      readStream("session_one", true).pipe(
        Effect.flip,
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(failure).toBe("busy");
  });
});
