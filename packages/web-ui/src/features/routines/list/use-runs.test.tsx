import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it, vi } from "vitest";

import { makeFire, routineId } from "../../../testing/fixture-node.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import {
  answerWith,
  type Script,
} from "../../../testing/scripted-transport.js";

import {
  followRuns,
  RUNS_LIMIT,
  RUNS_POLL_SECONDS,
  type RunsState,
} from "./use-runs.js";

const page = { items: [makeFire(1, 1)], method: "routine.runs" };

const step = Effect.andThen(TestClock.adjust("100 millis"), Effect.yieldNow);

const wait = (seconds: number) =>
  Effect.forEach(Array.from({ length: seconds * 10 }), () => step, {
    discard: true,
  });

/**
 * Runs the program of the hook on a scripted Node and moves the test clock on
 * by `seconds`. Returns every state it reported and every request it sent.
 */
const follow = async (script: Script, seconds: number, filter?: string) => {
  const { host, requests } = scriptedReads(answerWith(script));
  const seen: RunsState[] = [];
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forkScoped(
        followRuns(host.request, filter, (state) => {
          seen.push(state);
        }),
      );
      yield* wait(seconds);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
  return { requests, seen };
};

const statuses = (seen: readonly RunsState[]) =>
  seen.map(({ status }) => status);

describe("the runs read", () => {
  it("reports loading, then the newest runs of every Routine", async () => {
    const { requests, seen } = await follow(
      { "routine.runs": { result: page } },
      5,
    );
    expect(statuses(seen)).toEqual(["loading", "ready"]);
    expect(requests.map(({ method }) => method)).toEqual(["routine.runs"]);
    expect(requests[0]?.parameters).toEqual({ limit: RUNS_LIMIT });
    const ready = seen[1];
    if (ready?.status !== "ready") throw new Error("Expected a read.");
    expect(ready.value.items.map(({ id }) => id)).toEqual([makeFire(1, 1).id]);
    expect(ready.value.truncated).toBe(false);
    expect(ready.value.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/u);
  });

  it("asks for the runs of the chosen Routine", async () => {
    const { requests } = await follow(
      { "routine.runs": { result: page } },
      5,
      routineId(1),
    );
    expect(requests[0]?.parameters).toEqual({
      limit: RUNS_LIMIT,
      routineId: routineId(1),
    });
  });

  it("reads again after each period and not before", async () => {
    const early = await follow(
      { "routine.runs": { result: page } },
      RUNS_POLL_SECONDS - 2,
    );
    expect(early.requests).toHaveLength(1);
    const later = await follow(
      { "routine.runs": { result: page } },
      RUNS_POLL_SECONDS * 2 + 5,
    );
    expect(later.requests).toHaveLength(3);
    expect(statuses(later.seen)).toEqual([
      "loading",
      "ready",
      "ready",
      "ready",
    ]);
    const [, first, second] = later.seen.map((state) =>
      state.status === "ready" ? Date.parse(state.value.updatedAt) : 0,
    );
    expect((second ?? 0) - (first ?? 0)).toBeGreaterThanOrEqual(
      RUNS_POLL_SECONDS * 1000,
    );
  });

  it("says the Node holds more runs when it names a next page", async () => {
    const { seen } = await follow(
      { "routine.runs": { result: { ...page, nextCursor: "cursor_1" } } },
      5,
    );
    const ready = seen[1];
    expect(ready?.status === "ready" && ready.value.truncated).toBe(true);
  });
});

describe("the runs read of a Node that fails", () => {
  it("reports a Node that lacks the operation as unavailable and keeps asking", async () => {
    const { requests, seen } = await follow(
      { "routine.runs": { refusal: "unsupported_method" } },
      RUNS_POLL_SECONDS + 5,
    );
    expect(statuses(seen)).toEqual(["loading", "unavailable", "unavailable"]);
    expect(requests).toHaveLength(2);
  });

  it("reports a Node from before row E, which rejects the request frame, as unavailable", async () => {
    const { seen } = await follow(
      { "routine.runs": { refusal: "frame_invalid" } },
      5,
    );
    expect(statuses(seen)).toEqual(["loading", "unavailable"]);
  });

  it("reports a refused read as denied and a silent Node as offline", async () => {
    const denied = await follow(
      { "routine.runs": { refusal: "authorization_failed" } },
      5,
    );
    expect(statuses(denied.seen)).toEqual(["loading", "denied"]);
    const offline = await follow({ "routine.runs": { silence: true } }, 5);
    expect(statuses(offline.seen)).toEqual(["loading", "offline"]);
  });

  it("recovers on the next read after a fault", async () => {
    const { seen } = await follow(
      {
        "routine.runs": [{ silence: true }, { result: page }],
      },
      RUNS_POLL_SECONDS + 5,
    );
    expect(statuses(seen)).toEqual(["loading", "offline", "ready"]);
  });

  it("stops reading when it is interrupted", async () => {
    const { host, requests } = scriptedReads(
      answerWith({ "routine.runs": { result: page } }),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Effect.forkScoped(
              followRuns(host.request, undefined, vi.fn()),
            );
            yield* wait(2);
          }),
        );
        yield* wait(RUNS_POLL_SECONDS * 3);
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(requests).toHaveLength(1);
  });
});
