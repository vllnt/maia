import { Cause, Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import {
  CONNECTED,
  type ConnectionState,
  DROPPED_REASON,
  makeLinkState,
  OFFLINE_AFTER,
  reasonOf,
  REFUSED_REASON,
  type Retrying,
  stateOf,
  TIMED_OUT_REASON,
} from ".";

const TRY: Retrying = { attempt: 2, nextAt: 5000, reason: "Dropped." };

const onTestClock = <TValue>(program: Effect.Effect<TValue>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestClock.layer())));

/** Lets forked waits start on the scheduler. */
const idle = TestClock.withLive(Effect.sleep("10 millis"));

const dropped = new Error("The socket closed.");

/** The change feed's wait after `attempt` failed tries: 1 s, doubling, up to 30 s. */
const waitOf = (attempt: number) =>
  Duration.seconds(Math.min(2 ** (attempt - 1), 30));

describe("the one state of the link", () => {
  it.each<[string, Parameters<typeof stateOf>[0], ConnectionState]>([
    [
      "connected with no failed path",
      { check: undefined, feed: undefined },
      CONNECTED,
    ],
    [
      "reconnecting while the feed fails",
      { check: undefined, feed: TRY },
      { kind: "reconnecting", ...TRY },
    ],
    [
      "offline once the feed failed OFFLINE_AFTER times in a row",
      { check: undefined, feed: { ...TRY, attempt: OFFLINE_AFTER } },
      { kind: "offline", reason: TRY.reason },
    ],
    [
      "reconnecting on the session check before the feed",
      {
        check: { ...TRY, reason: REFUSED_REASON },
        feed: { ...TRY, attempt: OFFLINE_AFTER },
      },
      { kind: "reconnecting", ...TRY, reason: REFUSED_REASON },
    ],
    [
      "auth expired once the check ended the session",
      { check: "ended", feed: TRY },
      { kind: "authExpired" },
    ],
  ])("is %s", (_name, phases, state) => {
    expect(stateOf(phases)).toEqual(state);
  });

  it("says why a try failed: a timeout, or a dropped connection", () => {
    expect(reasonOf(new Cause.TimeoutError())).toBe(TIMED_OUT_REASON);
    expect(reasonOf(dropped)).toBe(DROPPED_REASON);
  });
});

describe("the change feed's tries", () => {
  it("show each failed try with its attempt and next try time, then connected once the feed delivers", async () => {
    const seen = await onTestClock(
      Effect.gen(function* () {
        const link = makeLinkState();
        const states: ConnectionState[] = [];
        link.state.subscribe(() => states.push(link.state.current()));
        yield* TestClock.adjust("1 minute");
        const first = yield* Effect.forkChild(
          link.feedTries.wait(1, waitOf(1), dropped),
        );
        yield* idle;
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(first);
        const second = yield* Effect.forkChild(
          link.feedTries.wait(2, waitOf(2), dropped),
        );
        yield* idle;
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(second);
        yield* link.feedTries.delivered;
        return states;
      }),
    );
    expect(seen).toEqual([
      {
        attempt: 1,
        kind: "reconnecting",
        nextAt: 61_000,
        reason: DROPPED_REASON,
      },
      {
        attempt: 2,
        kind: "reconnecting",
        nextAt: 63_000,
        reason: DROPPED_REASON,
      },
      CONNECTED,
    ]);
  });

  it("shows offline from OFFLINE_AFTER failed tries, waiting at most 30 s", async () => {
    const state = await onTestClock(
      Effect.gen(function* () {
        const link = makeLinkState();
        const fiber = yield* Effect.forkChild(
          link.feedTries.wait(
            OFFLINE_AFTER + 3,
            waitOf(OFFLINE_AFTER + 3),
            dropped,
          ),
        );
        yield* idle;
        const offline = link.state.current();
        yield* TestClock.adjust("30 seconds");
        yield* Fiber.join(fiber);
        return offline;
      }),
    );
    expect(state).toEqual({ kind: "offline", reason: DROPPED_REASON });
  });

  it("ends a wait at Retry now, before its time", async () => {
    const ended = await onTestClock(
      Effect.gen(function* () {
        const link = makeLinkState();
        const fiber = yield* Effect.forkChild(
          link.feedTries.wait(4, waitOf(4), dropped),
        );
        yield* idle;
        yield* link.retryNow;
        yield* idle;
        return fiber.pollUnsafe() !== undefined;
      }),
    );
    expect(ended).toBe(true);
  });

  it("waits the whole wait again after a Retry now", async () => {
    const ended = await onTestClock(
      Effect.gen(function* () {
        const link = makeLinkState();
        yield* link.retryNow;
        const fiber = yield* Effect.forkChild(
          link.feedTries.wait(1, waitOf(1), dropped),
        );
        yield* idle;
        return fiber.pollUnsafe() !== undefined;
      }),
    );
    expect(ended).toBe(false);
  });

  it("shows connected once the feed stops, as at a sign-out", async () => {
    const state = await onTestClock(
      Effect.gen(function* () {
        const link = makeLinkState();
        yield* Effect.forkChild(link.feedTries.wait(2, waitOf(2), dropped));
        yield* idle;
        yield* link.feedTries.stopped;
        return link.state.current();
      }),
    );
    expect(state).toEqual(CONNECTED);
  });
});

describe("the session check's waits", () => {
  it("show reconnecting with the refusal as the reason, then auth expired once it ended, until a sign-in", async () => {
    const seen = await onTestClock(
      Effect.gen(function* () {
        const link = makeLinkState();
        const fiber = yield* Effect.forkChild(
          link.checkWait(1, Duration.seconds(2)),
        );
        yield* idle;
        const waiting = link.state.current();
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(fiber);
        yield* link.checkSettled(true);
        const ended = link.state.current();
        yield* link.signedIn;
        return [waiting, ended, link.state.current()];
      }),
    );
    expect(seen).toEqual([
      {
        attempt: 1,
        kind: "reconnecting",
        nextAt: 2000,
        reason: REFUSED_REASON,
      },
      { kind: "authExpired" },
      CONNECTED,
    ]);
  });

  it("shows connected again once the check finds the session holds", async () => {
    const state = await onTestClock(
      Effect.gen(function* () {
        const link = makeLinkState();
        yield* Effect.forkChild(link.checkWait(1, Duration.seconds(2)));
        yield* idle;
        yield* link.checkSettled(false);
        return link.state.current();
      }),
    );
    expect(state).toEqual(CONNECTED);
  });
});
