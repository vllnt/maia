import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../connection";
import {
  failedWith,
  fakePage,
  refused,
  type Sent,
  succeeded,
} from "../testing/fake-page";

import { readStream } from "./read";

const read = (answer: (sent: Sent) => Response) => {
  const page = fakePage(answer);
  return {
    page,
    stream: Effect.runPromise(
      readStream("session_one").pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    ),
  };
};

const HISTORY = {
  executor: "codex-cli",
  messages: [
    { index: 0, role: "user", text: "Hello", truncated: false },
    { index: 1, role: "assistant", text: "Hi", truncated: false },
  ],
  method: "session.history.read",
  nativeId: "native_one",
  offset: 0,
};

const QUEUE = {
  activeTurn: { id: "turn_one", revision: "2", state: "running" },
  method: "turn.queue.list",
  queue: [
    {
      createdAt: "2026-11-23T08:00:00.000Z",
      id: "turn_two",
      inputPreview: "next",
      position: 1,
      revision: "1",
    },
  ],
  sessionId: "session_one",
};

/** A Node whose Session has no turn running and none waiting. */
const QUIET = {
  method: "turn.queue.list",
  queue: [],
  sessionId: "session_one",
};

describe("reading a Session's stream", () => {
  it("reads the transcript of the Session and the turn that runs", async () => {
    const { page, stream } = read((sent) =>
      succeeded(sent, sent.body.includes("turn.queue.list") ? QUEUE : HISTORY),
    );
    const result = await stream;
    expect(result.messages.map(({ text }) => text)).toEqual(["Hello", "Hi"]);
    expect(result.activeTurn?.id).toBe("turn_one");
    expect(result.queued).toBe(1);
    expect(result.fault).toBeUndefined();
    expect(
      page.sent.some(({ body }) => body.includes('"kind":"session"')),
    ).toBe(true);
  });

  it("follows the next page of a long history", async () => {
    const { stream } = read((sent) => {
      if (sent.body.includes("turn.queue.list")) return succeeded(sent, QUIET);
      return succeeded(
        sent,
        sent.body.includes('"offset":0')
          ? { ...HISTORY, nextOffset: 2 }
          : {
              ...HISTORY,
              messages: [
                { index: 2, role: "user", text: "More", truncated: false },
              ],
              offset: 2,
            },
      );
    });
    const { messages } = await stream;
    expect(messages.map(({ index }) => index)).toEqual([0, 1, 2]);
  });

  it("still says no turn runs when the Node has no history, and names why", async () => {
    const { stream } = read((sent) =>
      sent.body.includes("turn.queue.list")
        ? succeeded(sent, QUIET)
        : refused(sent),
    );
    const result = await stream;
    expect(result.fault).toBe("denied");
    expect(result.messages).toEqual([]);
    expect(result.activeTurn).toBeUndefined();
  });

  it("shows a Session that has not run as an empty transcript, not a Node that did not answer", async () => {
    const { stream } = read((sent) =>
      sent.body.includes("turn.queue.list")
        ? succeeded(sent, QUIET)
        : failedWith(
            sent,
            {
              code: "resource_not_found",
              message:
                "The Session has no native Claude Code or Codex session yet.",
            },
            404,
          ),
    );
    const result = await stream;
    expect(result.fault).toBeUndefined();
    expect(result.messages).toEqual([]);
  });
});
