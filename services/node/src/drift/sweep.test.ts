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
  const calls: { after: string; watchingSince: number }[] = [];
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
    "runs one pass a minute from the Node's start and the next page at once",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* TestClock.setTime(START);
          const { calls, store } = recordingStore(["session_m", "", ""]);
          yield* startDriftSweep(store);
          yield* TestClock.adjust(DRIFT_SWEEP_INTERVAL_MILLISECONDS - 1);
          expect(calls).toEqual([]);
          yield* TestClock.adjust(1);
          expect(calls).toEqual([
            { after: "", watchingSince: START },
            { after: "session_m", watchingSince: START },
          ]);
          yield* TestClock.adjust(DRIFT_SWEEP_INTERVAL_MILLISECONDS);
          expect(calls.length).toBe(3);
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
