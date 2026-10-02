import { it } from "@effect/vitest";
import { type Turn, turnSchema } from "@maiaos/protocol";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import { waitTurns } from "./wait.js";

const baseTurn = {
  createdAt: "2026-08-10T08:00:00.000Z",
  input: { text: "Summarize", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_wait",
  sessionRevision: "4",
  updatedAt: "2026-08-10T08:00:00.000Z",
} as const;

const settledDetail = (state: Turn["state"]) => {
  if (state === "completed") return { responseText: "Done." };
  if (state === "failed" || state === "outcome-unknown")
    return { failureReason: "runtime_failed" };
  return {};
};

const turnIn = (id: string, state: Turn["state"]): Turn =>
  turnSchema.parse({ ...baseTurn, ...settledDetail(state), id, state });

const makeTurns = (states: readonly (readonly [string, Turn["state"]])[]) => {
  const current = new Map(states);
  return {
    database: {
      showTurn: (turnId: string) => {
        const state = current.get(turnId);
        return state === undefined
          ? Effect.fail(
              makeNodeRuntimeError("resource_not_found", "No such turn."),
            )
          : Effect.succeed({
              method: "turn.show" as const,
              turn: turnIn(turnId, state),
            });
      },
    },
    settle: (turnId: string, state: Turn["state"]) =>
      Effect.sync(() => current.set(turnId, state)),
  };
};

describe("turn.wait", () => {
  it.effect("returns at once when every listed turn already settled", () =>
    Effect.gen(function* () {
      const { database } = makeTurns([["turn_a", "completed"]]);
      const result = yield* waitTurns(database, {
        mode: "all",
        turnIds: ["turn_a", "turn_a"],
        waitMilliseconds: 4000,
      });
      expect(result.satisfied).toBe(true);
      expect(result.turns).toEqual([
        expect.objectContaining({ id: "turn_a", state: "completed" }),
      ]);
    }),
  );

  it.effect("holds until all turns settle and reports the settled set", () =>
    Effect.gen(function* () {
      const turns = makeTurns([
        ["turn_a", "running"],
        ["turn_b", "queued"],
      ]);
      const fiber = yield* Effect.forkChild(
        waitTurns(turns.database, {
          mode: "all",
          turnIds: ["turn_a", "turn_b"],
          waitMilliseconds: 4000,
        }),
      );
      yield* TestClock.adjust("400 millis");
      yield* turns.settle("turn_a", "completed");
      yield* TestClock.adjust("400 millis");
      expect(fiber.pollUnsafe()).toBeUndefined();
      yield* turns.settle("turn_b", "failed");
      yield* TestClock.adjust("200 millis");
      const result = yield* Fiber.join(fiber);
      expect(result.satisfied).toBe(true);
      expect(result.turns.map((turn) => turn.state)).toEqual([
        "completed",
        "failed",
      ]);
    }),
  );

  it.effect("any mode returns on the first settled turn", () =>
    Effect.gen(function* () {
      const turns = makeTurns([
        ["turn_a", "running"],
        ["turn_b", "running"],
      ]);
      const fiber = yield* Effect.forkChild(
        waitTurns(turns.database, {
          mode: "any",
          turnIds: ["turn_a", "turn_b"],
          waitMilliseconds: 4000,
        }),
      );
      yield* turns.settle("turn_b", "interrupted");
      yield* TestClock.adjust("200 millis");
      const result = yield* Fiber.join(fiber);
      expect(result.satisfied).toBe(true);
      expect(result.turns.map((turn) => turn.state)).toEqual([
        "running",
        "interrupted",
      ]);
    }),
  );

  it.effect("returns unsatisfied at its bounded deadline", () =>
    Effect.gen(function* () {
      const turns = makeTurns([["turn_a", "running"]]);
      const fiber = yield* Effect.forkChild(
        waitTurns(turns.database, {
          mode: "all",
          turnIds: ["turn_a"],
          waitMilliseconds: 1000,
        }),
      );
      yield* TestClock.adjust("1 second");
      const result = yield* Fiber.join(fiber);
      expect(result).toEqual({
        method: "turn.wait",
        satisfied: false,
        turns: [
          {
            id: "turn_a",
            revision: "1",
            sessionId: "session_wait",
            state: "running",
            updatedAt: "2026-08-10T08:00:00.000Z",
          },
        ],
      });
    }),
  );

  it.effect("fails on an unknown turn instead of waiting", () =>
    Effect.gen(function* () {
      const { database } = makeTurns([]);
      const error = yield* Effect.flip(
        waitTurns(database, {
          mode: "all",
          turnIds: ["turn_missing"],
          waitMilliseconds: 1000,
        }),
      );
      expect(error.code).toBe("resource_not_found");
    }),
  );
});
