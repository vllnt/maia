import { makeAgentsView, type RecordsState } from "@maiaos/client-core/records";
import type { AgentRecord } from "@maiaos/sdk";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import {
  answerFrom,
  FIXTURE_NODE,
  PROJECT,
  STATUS_RESULT,
} from "../testing/fixture-node.js";
import { scriptedReads } from "../testing/scripted-reads.js";

import { followRecords, type RecordsSource } from "./use-records.js";
import { routinesSource } from "./use-routines.js";

const agentsSource: RecordsSource<AgentRecord> = {
  make: (emit) => makeAgentsView({ projectId: PROJECT }, emit),
};

/** What a test runs the hook's program against, and when it has seen enough. */
type Scenario<TRecord> = {
  /** The Node refuses this method with this protocol code. */
  readonly refuses?: { readonly code: string; readonly method: string };
  /** The Node reports a new process instance once it served a list. */
  readonly restarts?: boolean;
  /** Whether the Node served every read the scenario waits for. */
  readonly served: (calls: readonly string[]) => boolean;
  readonly source: RecordsSource<TRecord>;
};

const nodeAnswering = <TRecord>({ refuses, restarts }: Scenario<TRecord>) => {
  const answer = answerFrom(
    FIXTURE_NODE,
    refuses === undefined ? {} : { [refuses.method]: refuses.code },
  );
  let lists = 0;
  return (method: string, parameters: unknown) => {
    if (method.endsWith(".list")) lists += 1;
    return method === "node.status"
      ? {
          result: {
            ...STATUS_RESULT,
            instanceId:
              restarts === true && lists > 0
                ? "instance_two"
                : STATUS_RESULT.instanceId,
          },
        }
      : answer(method, parameters);
  };
};

const count = (calls: readonly string[], method: string) =>
  calls.filter((called) => called === method).length;

const step = Effect.andThen(TestClock.adjust("100 millis"), Effect.yieldNow);

/** Steps after the Node served the last read, so the reads that follow it apply too. */
const DRAIN_STEPS = 10;

/** What a person sees of the list: the state the hook last set. */
const lastOf = <TRecord>(seen: readonly RecordsState<TRecord>[]) => seen.at(-1);

const settled = <TRecord>(seen: readonly RecordsState<TRecord>[]) => {
  const last = lastOf(seen);
  return (
    last?.capability !== "loading" &&
    (last?.capability !== "available" || !last.refreshing)
  );
};

/**
 * Runs the hook's program on a scripted Node and moves the test clock to
 * `seconds` since the start, then on until the Node served what the scenario
 * waits for and the last state settled, and a second on. Returns every state
 * the hook set.
 */
const runUntil = <TRecord>(seconds: number, scenario: Scenario<TRecord>) => {
  const { calls, reads } = scriptedReads(nodeAnswering(scenario));
  const seen: RecordsState<TRecord>[] = [];
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forkScoped(
        followRecords(scenario.source, (state) => {
          seen.push(state);
        }),
      );
      yield* Effect.forEach(Array.from({ length: seconds * 10 }), () => step, {
        discard: true,
      });
      yield* Effect.repeat(step, {
        until: () => scenario.served(calls) && settled(seen),
      });
      yield* Effect.forEach(Array.from({ length: DRAIN_STEPS }), () => step, {
        discard: true,
      });
      return seen;
    }).pipe(
      Effect.scoped,
      Effect.provide(reads.layer),
      Effect.provide(TestClock.layer()),
    ),
  );
};

const noticesOf = <TRecord>(seen: readonly RecordsState<TRecord>[]) =>
  seen.flatMap((state) =>
    state.capability === "available" && state.reloaded === true
      ? [state.reloadReason]
      : [],
  );

/** The notice the last state shows, as a person sees it. */
const lastNoticeOf = <TRecord>(seen: readonly RecordsState<TRecord>[]) => {
  const last = lastOf(seen);
  return last?.capability === "available" ? last.reloadReason : undefined;
};

const agentsRead = (times: number) => ({
  served: (calls: readonly string[]) => count(calls, "agents.list") >= times,
  source: agentsSource,
});

const routinesRead = (times: number) => ({
  served: (calls: readonly string[]) =>
    count(calls, "routine.list") >= times &&
    count(calls, "routine.show") >= times,
  source: routinesSource,
});

describe("the timed reread of a list", () => {
  it("shows no reload notice on an idle list at 31 seconds", async () => {
    const seen = await runUntil(31, agentsRead(2));
    expect(settled(seen)).toBe(true);
    expect(noticesOf(seen)).toEqual([]);
  });

  it("shows no reload notice on an idle list at 120 seconds", async () => {
    const seen = await runUntil(120, agentsRead(4));
    expect(settled(seen)).toBe(true);
    expect(noticesOf(seen)).toEqual([]);
  });

  it("still says why when the Node restarted", async () => {
    const seen = await runUntil(31, { ...agentsRead(2), restarts: true });
    expect(noticesOf(seen)).toEqual(["instance-changed"]);
    expect(lastNoticeOf(seen)).toBe("instance-changed");
  });

  it("keeps the restart notice on Routines after the history reread", async () => {
    const seen = await runUntil(31, { ...routinesRead(2), restarts: true });
    expect(lastOf(seen)?.capability).toBe("available");
    expect(lastNoticeOf(seen)).toBe("instance-changed");
  });

  it("keeps a fault on screen with no loading state between rereads", async () => {
    const seen = await runUntil(60, {
      ...agentsRead(3),
      refuses: { code: "unsupported_method", method: "agents.list" },
    });
    const faults = seen.slice(
      seen.findIndex(({ capability }) => capability === "unavailable"),
    );
    expect(faults.length).toBeGreaterThanOrEqual(3);
    expect(faults.map(({ capability }) => capability)).toEqual(
      faults.map(() => "unavailable"),
    );
  });
});
