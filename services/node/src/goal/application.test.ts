import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { executeGoalRequest } from "./application.js";
import type { GoalRequest } from "./contract.js";
import {
  clearGoal,
  makeGoalTestStore,
  setGoal,
  showGoal,
  updateGoal,
} from "./testing/store-fixture.js";

/** A Node's goal services over the migrated test database, with the operator `fixture` authenticated. */
const setup = Effect.gen(function* () {
  const { database, operations } = yield* makeGoalTestStore;
  const services = {
    database: operations,
    interruptTurn: () => Effect.void,
    profile: "fixture",
  };
  return {
    goals: () => database.prepare("SELECT * FROM session_goals").all(),
    run: (request: GoalRequest) => executeGoalRequest(services, request),
    services,
  };
});

describe("who may set a Session's goal", () => {
  it.effect(
    "refuses a caller that carries an Invocation credential, for every operation",
    () =>
      Effect.gen(function* () {
        const { goals, services } = yield* setup;
        const credential = new Uint8Array(32).fill(7);
        const requests: readonly GoalRequest[] = [
          setGoal({}),
          showGoal(),
          updateGoal({}),
          clearGoal({}),
        ];
        const errors = yield* Effect.forEach(requests, (request) =>
          Effect.flip(executeGoalRequest(services, request, credential)),
        );
        errors.forEach((error) => {
          expect(error.code).toBe("authentication_failed");
        });
        expect(goals()).toEqual([]);
      }),
  );

  it.effect("lets the authenticated operator set, show and clear a goal", () =>
    Effect.gen(function* () {
      const { run } = yield* setup;
      const set = yield* run(setGoal({}));
      expect(set).toMatchObject({ delivery: "new", method: "goal.set" });
      expect(yield* run(showGoal())).toMatchObject({
        goal: { revision: "1", text: "Ship the slice." },
        method: "goal.show",
      });
      expect(yield* run(clearGoal({}))).toMatchObject({
        delivery: "new",
        method: "goal.clear",
        revision: "2",
      });
    }),
  );
});
