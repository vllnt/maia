import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import type { DriftDatabaseOperations } from "./database-operations.js";
import { DRIFT_SWEEP_INTERVAL_MILLISECONDS } from "./rules.js";
import { startDriftSweep } from "./sweep.js";

const START = Date.parse("2026-11-26T10:00:00.000Z");

/** A store whose passes return the given cursors in turn, fail at call `failAt`, and record each call. */
const recordingStore = (results: readonly string[], failAt = -1) => {
  const calls: { after: string }[] = [];
  const store: DriftDatabaseOperations = {
    sweepDrift: (input) =>
      Effect.suspend(() => {
        const call = calls.length;
        calls.push(input);
        return call === failAt
          ? Effect.fail(makeNodeRuntimeError("storage_failed", "Failed."))
          : Effect.succeed(results[call] ?? "");
      }),
  };
  return { calls, store };
};

describe("the goal-drift sweep schedule", () => {
  it.effect(
    "runs its first pass one minute after the Node's start, never at the start, then one a minute and the next page at once",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(START);
          const { calls, store } = recordingStore(["session_m", "", ""]);
          yield* startDriftSweep(store);
          yield* TestClock.adjust(DRIFT_SWEEP_INTERVAL_MILLISECONDS - 1);
          expect(calls).toEqual([]);
          yield* TestClock.adjust(1);
          expect(calls).toEqual([{ after: "" }, { after: "session_m" }]);
          yield* TestClock.adjust(DRIFT_SWEEP_INTERVAL_MILLISECONDS);
          expect(calls.length).toBe(3);
        }),
      ),
  );

  it.effect(
    "holds the sweep interval at one minute, so a pass after a restart comes within two minutes of the start",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(START);
          const { calls, store } = recordingStore([]);
          yield* startDriftSweep(store);
          yield* TestClock.adjust(59_999);
          expect(calls).toEqual([]);
          yield* TestClock.adjust(1);
          expect(calls.length).toBe(1);
          yield* TestClock.adjust(60_000);
          expect(calls.length).toBe(2);
        }),
      ),
  );

  it.effect(
    "keeps running after a failed pass and starts again from the first page",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(START);
          const { calls, store } = recordingStore(["session_m", "", ""], 1);
          yield* startDriftSweep(store);
          yield* TestClock.adjust(DRIFT_SWEEP_INTERVAL_MILLISECONDS);
          expect(calls.map(({ after }) => after)).toEqual(["", "session_m"]);
          yield* TestClock.adjust(DRIFT_SWEEP_INTERVAL_MILLISECONDS);
          expect(calls.map(({ after }) => after)).toEqual([
            "",
            "session_m",
            "",
          ]);
        }),
      ),
  );
});
