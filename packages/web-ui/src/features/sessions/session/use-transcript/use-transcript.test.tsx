import { Effect, Queue } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it, vi } from "vitest";

import { SESSION } from "../../../../testing/fixture-node.js";
import { scriptedReads } from "../../../../testing/scripted-reads.js";
import {
  answerWith,
  type Reply,
  type Script,
  type ScriptedRequest,
} from "../../../../testing/scripted-transport.js";
import {
  completedEvent,
  completedTurn,
  makeEventLog,
  queuedEvent,
  queuedTurn,
  runningSession,
  runningTurn,
  sessionShowReply,
  startedEvent,
  turnId,
  turnShowReply,
} from "../testing/transcript-fixtures.js";

import {
  followTranscript,
  REFUSED_POLL_SECONDS,
  TRANSCRIPT_POLL_SECONDS,
  TRANSCRIPT_TURNS,
  type TranscriptSnapshot,
  type TranscriptState,
  type Wake,
} from "./use-transcript.js";

const step = Effect.andThen(TestClock.adjust("100 millis"), Effect.yieldNow);

const wait = (seconds: number) =>
  Effect.forEach(Array.from({ length: seconds * 10 }), () => step, {
    discard: true,
  });

const parameterOf = (parameters: unknown, name: string): string =>
  parameters !== null && typeof parameters === "object"
    ? String(Reflect.get(parameters, name))
    : "";

/** The turns a scripted Node holds, by identifier. */
const turnsAnswer =
  (held: ReadonlyMap<string, Parameters<typeof turnShowReply>[0]>) =>
  (parameters: unknown): Reply => {
    const turn = held.get(parameterOf(parameters, "turnId"));
    return turn === undefined
      ? { refusal: "resource_not_found" }
      : turnShowReply(turn);
  };

/**
 * Runs the program of the hook on a scripted Node and moves the test clock on
 * by `seconds`, offering one wakeup after `wakeAfter` seconds when given.
 * Returns every state it reported and every request it sent.
 */
const follow = async (script: Script, seconds: number, wakeAfter = 0) => {
  const { client, requests } = scriptedReads(answerWith(script));
  const seen: TranscriptState[] = [];
  await Effect.runPromise(
    Effect.gen(function* () {
      const wakeups = yield* Queue.sliding<Wake>(1);
      yield* Effect.forkScoped(
        followTranscript(client, SESSION, {
          emit: (state) => {
            seen.push(state);
          },
          wakeups,
        }),
      );
      yield* wait(wakeAfter);
      if (wakeAfter > 0) yield* Queue.offer(wakeups, "wake");
      yield* wait(seconds - wakeAfter);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
  return { requests, seen };
};

const statuses = (seen: readonly TranscriptState[]) =>
  seen.map(({ status }) => status);

const snapshotOf = (state: TranscriptState | undefined): TranscriptSnapshot => {
  if (state?.status !== "ready") throw new Error("Expected a transcript.");
  return state.value;
};

const callsOf = (requests: readonly ScriptedRequest[], method: string) =>
  requests.filter((request) => request.method === method);

const cursorsOf = (requests: readonly ScriptedRequest[]) =>
  callsOf(requests, "session.events.list").map(({ parameters }) =>
    parameterOf(parameters, "afterSessionCursor"),
  );

const FIRST_TURNS = new Map([
  [turnId(1), completedTurn(1, "Reply 1")],
  [turnId(2), runningTurn(2)],
]);

const firstLog = (pageSize?: number) => {
  const log = makeEventLog(pageSize);
  log.append(
    queuedEvent(1, 1),
    startedEvent(2, 1),
    completedEvent(3, 1),
    queuedEvent(4, 2),
    startedEvent(5, 2),
  );
  return log;
};

type EventLog = ReturnType<typeof makeEventLog>;

/** A scripted Node that serves the event log, the Session and the turns held. */
const scriptOf = (
  log: EventLog,
  held: ReadonlyMap<string, Parameters<typeof turnShowReply>[0]> = FIRST_TURNS,
  events: (parameters: unknown, call: number) => Reply = (parameters) =>
    log.answer(parameters),
): Script => ({
  "session.events.list": events,
  "session.show": sessionShowReply(runningSession()),
  "turn.show": turnsAnswer(held),
});

describe("the transcript read", () => {
  it("reports loading, then each turn with its text in order and the running turn", async () => {
    const log = firstLog();
    const { seen } = await follow(
      {
        ...scriptOf(log),
        "session.show": sessionShowReply(runningSession("7")),
      },
      1,
    );
    expect(statuses(seen)).toEqual(["loading", "ready"]);
    const ready = snapshotOf(seen[1]);
    expect(ready.turns.map(({ id }) => id)).toEqual([turnId(1), turnId(2)]);
    expect(ready.turns[0]).toMatchObject({
      input: { text: "Message 1" },
      responseText: "Reply 1",
      state: "completed",
    });
    expect(ready.runningTurnId).toBe(turnId(2));
    expect(ready.session.revision).toBe("7");
  });

  it("pages the events through the next cursor the Node names, and shows the first page before the rest is read", async () => {
    const log = firstLog(2);
    const { requests, seen } = await follow(scriptOf(log), 1);
    expect(cursorsOf(requests)).toEqual(["0", "2", "4"]);
    expect(statuses(seen)).toEqual(["loading", "ready", "ready"]);
    const first = snapshotOf(seen[1]);
    expect(first.partial).toBe(true);
    expect(first.turns.map(({ id }) => id)).toEqual([turnId(1)]);
    expect(first.runningTurnId).toBeUndefined();
    const last = snapshotOf(seen[2]);
    expect(last.partial).toBeUndefined();
    expect(last.turns).toHaveLength(2);
    expect(last.runningTurnId).toBe(turnId(2));
  });
});

describe("the transcript polling", () => {
  it("picks up a new turn on the next poll and fetches again only the turns an event names", async () => {
    const log = firstLog();
    const held = new Map(FIRST_TURNS);
    const afterFirstRead = (parameters: unknown, call: number): Reply => {
      if (call === 1) {
        log.append(completedEvent(6, 2), queuedEvent(7, 3));
        held.set(turnId(2), completedTurn(2, "Reply 2"));
        held.set(turnId(3), queuedTurn(3));
      }
      return log.answer(parameters);
    };
    const { requests, seen } = await follow(
      {
        ...scriptOf(log, held, afterFirstRead),
        "session.show": [
          sessionShowReply(runningSession("7")),
          sessionShowReply(runningSession("9")),
        ],
      },
      TRANSCRIPT_POLL_SECONDS * 2 + 1,
    );
    expect(statuses(seen)).toEqual(["loading", "ready", "ready", "ready"]);
    const second = snapshotOf(seen[2]);
    expect(second.turns.map(({ id }) => id)).toEqual([
      turnId(1),
      turnId(2),
      turnId(3),
    ]);
    expect(second.turns[1]).toMatchObject({
      responseText: "Reply 2",
      state: "completed",
    });
    expect(second.runningTurnId).toBeUndefined();
    expect(second.session.revision).toBe("9");
    expect(cursorsOf(requests)).toEqual(["0", "5", "7"]);
    expect(
      callsOf(requests, "turn.show").map(({ parameters }) =>
        parameterOf(parameters, "turnId"),
      ),
    ).toEqual([turnId(1), turnId(2), turnId(2), turnId(3)]);
  });
});

describe("the transcript wake", () => {
  it("reads again at once when it is woken, not at the end of the wait", async () => {
    const log = firstLog();
    const held = new Map(FIRST_TURNS);
    const { seen } = await follow(
      scriptOf(log, held, (parameters, call) => {
        if (call === 1) {
          log.append(completedEvent(6, 2));
          held.set(turnId(2), completedTurn(2, "Reply 2"));
        }
        return log.answer(parameters);
      }),
      1,
      0.5,
    );
    expect(statuses(seen)).toEqual(["loading", "ready", "ready"]);
    expect(snapshotOf(seen[2]).runningTurnId).toBeUndefined();
  });
});

describe("the transcript of a long history", () => {
  it("shows the newest turns of a longer history and counts them all", async () => {
    const log = makeEventLog();
    const held = new Map<string, ReturnType<typeof queuedTurn>>();
    const total = TRANSCRIPT_TURNS + 2;
    Array.from({ length: total }, (_, index) => index + 1).forEach((value) => {
      log.append(queuedEvent(value, value));
      held.set(turnId(value), queuedTurn(value));
    });
    const { requests, seen } = await follow(scriptOf(log, held), 1);
    const ready = snapshotOf(seen.at(-1));
    expect(ready.total).toBe(total);
    expect(ready.turns).toHaveLength(TRANSCRIPT_TURNS);
    expect(ready.turns[0]?.id).toBe(turnId(3));
    expect(callsOf(requests, "turn.show")).toHaveLength(total);
  });

  it("says the Node pruned events when it marks the page", async () => {
    const { seen } = await follow(
      {
        "session.events.list": {
          result: {
            headSessionCursor: "9",
            items: [],
            method: "session.events.list",
            oldestRetainedCursor: "5",
            sessionId: SESSION,
          },
        },
        "session.show": sessionShowReply(runningSession()),
      },
      1,
    );
    expect(snapshotOf(seen[1]).pruned).toBe(true);
  });
});

describe("the transcript read of a Node that fails", () => {
  it.each([
    {
      reads: 2,
      reply: { refusal: "unsupported_method" },
      seconds: REFUSED_POLL_SECONDS,
      status: "unavailable",
    },
    {
      reads: 2,
      reply: { refusal: "authorization_failed" },
      seconds: REFUSED_POLL_SECONDS,
      status: "denied",
    },
    {
      reads: 3,
      reply: { silence: true },
      seconds: TRANSCRIPT_POLL_SECONDS * 2,
      status: "offline",
    },
  ] as const)(
    "reports $status and asks again at the pace that fits the fault",
    async ({ reads, reply, seconds, status }) => {
      const { requests, seen } = await follow(
        { "session.events.list": reply },
        seconds + 1,
      );
      expect(statuses(seen)).toEqual([
        "loading",
        ...Array.from({ length: reads }, () => status),
      ]);
      expect(callsOf(requests, "session.events.list")).toHaveLength(reads);
    },
  );
});

describe("the transcript read that fails after an answer", () => {
  it("keeps the last transcript as stale when a later read fails, and repeats the events it missed", async () => {
    const log = firstLog();
    const { requests, seen } = await follow(
      scriptOf(log, FIRST_TURNS, (parameters, call) =>
        call === 1 ? { silence: true } : log.answer(parameters),
      ),
      TRANSCRIPT_POLL_SECONDS * 2 + 1,
    );
    expect(statuses(seen)).toEqual(["loading", "ready", "ready", "ready"]);
    const stale = snapshotOf(seen[2]);
    expect(stale.stale).toBe("offline");
    expect(stale.turns).toHaveLength(2);
    expect(snapshotOf(seen[3]).stale).toBeUndefined();
    expect(cursorsOf(requests)).toEqual(["0", "5", "5"]);
  });

  it("keeps the cursor of each page it read, so a failed page repeats alone", async () => {
    const log = firstLog(2);
    const { requests, seen } = await follow(
      scriptOf(log, FIRST_TURNS, (parameters, call) =>
        call === 1 ? { silence: true } : log.answer(parameters),
      ),
      TRANSCRIPT_POLL_SECONDS + 1,
    );
    expect(cursorsOf(requests)).toEqual(["0", "2", "2", "4"]);
    expect(snapshotOf(seen[2]).stale).toBe("offline");
    expect(snapshotOf(seen[3]).turns).toHaveLength(2);
  });

  it("keeps the place of a turn the Node does not give, and fetches it again", async () => {
    const log = firstLog();
    const held = new Map([[turnId(1), completedTurn(1, "Reply 1")]]);
    const { seen } = await follow(
      scriptOf(log, held, (parameters, call) => {
        if (call === 1) held.set(turnId(2), runningTurn(2));
        return log.answer(parameters);
      }),
      TRANSCRIPT_POLL_SECONDS + 1,
    );
    expect(statuses(seen)).toEqual(["loading", "ready", "ready"]);
    const first = snapshotOf(seen[1]);
    expect(first.turns[1]).toEqual({ id: turnId(2), state: "unavailable" });
    expect(first.runningTurnId).toBeUndefined();
    const second = snapshotOf(seen[2]);
    expect(second.turns[1]).toMatchObject({ state: "running" });
    expect(second.runningTurnId).toBe(turnId(2));
  });
});

describe("the end of the transcript read", () => {
  it("stops reading when it is interrupted", async () => {
    const log = firstLog();
    const { client, requests } = scriptedReads(answerWith(scriptOf(log)));
    await Effect.runPromise(
      Effect.gen(function* () {
        const wakeups = yield* Queue.sliding<Wake>(1);
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Effect.forkScoped(
              followTranscript(client, SESSION, { emit: vi.fn(), wakeups }),
            );
            yield* wait(1);
          }),
        );
        yield* wait(TRANSCRIPT_POLL_SECONDS * 5);
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(callsOf(requests, "session.events.list")).toHaveLength(1);
  });
});
