import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { GoalRequest } from "../records/index.js";
import {
  clearGoal,
  makeGoalTestStore,
  setGoal,
  showGoal,
  updateGoal,
} from "../testing/store-fixture.js";

import { executeGoalRequest } from "./application.js";

/** A Node's goal services over the migrated test database, with the operator `fixture` authenticated. */
const setup = Effect.gen(function* () {
  const { database, operations } = yield* makeGoalTestStore;
  const steers: { readonly commandId: string; readonly sessionId: string }[] =
    [];
  const steering = { fails: false };
  const mirrors: {
    readonly actorId: string;
    readonly commandId: string;
    readonly revision: string;
    readonly sessionId: string;
    readonly text?: string;
  }[] = [];
  const services = {
    database: operations,
    interruptTurn: () => Effect.void,
    mirrorGoal: (input: (typeof mirrors)[number]) =>
      steering.fails
        ? Effect.fail(makeNodeRuntimeError("outcome_unknown", "Lost."))
        : Effect.sync(() => {
            mirrors.push(input);
          }),
    profile: "fixture",
    steerGoal: (input: (typeof steers)[number]) =>
      steering.fails
        ? Effect.fail(makeNodeRuntimeError("outcome_unknown", "Lost."))
        : Effect.sync(() => {
            steers.push(input);
          }),
  };
  return {
    goals: () => database.prepare("SELECT * FROM session_goals").all(),
    mirrors,
    run: (request: GoalRequest) => executeGoalRequest(services, request),
    services,
    steering,
    steers,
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

describe("a goal change reaching the Session's running turn", () => {
  it.effect(
    "steers once for each new set, update and clear, never for a read or a retry",
    () =>
      Effect.gen(function* () {
        const { run, steers } = yield* setup;
        yield* run(setGoal({}));
        yield* run(setGoal({}));
        yield* run(showGoal());
        yield* run(updateGoal({}));
        yield* run(clearGoal({ expectedRevision: "2" }));
        expect(steers).toEqual([
          { commandId: "goal:command_set", sessionId: "session_01" },
          { commandId: "goal:command_update", sessionId: "session_01" },
          { commandId: "goal:command_clear", sessionId: "session_01" },
        ]);
      }),
  );

  it.effect("keeps the change when the steer and the mirror fail", () =>
    Effect.gen(function* () {
      const { run, steering } = yield* setup;
      steering.fails = true;
      expect(yield* run(setGoal({}))).toMatchObject({
        delivery: "new",
        goal: { revision: "1", version: 1 },
      });
      expect(yield* run(showGoal())).toMatchObject({
        goal: { revision: "1" },
      });
    }),
  );
});

describe("a person's goal change reaching the harness's own goal", () => {
  it.effect(
    "mirrors each new set, text update and clear once, never a change of the lines alone, a read or a retry",
    () =>
      Effect.gen(function* () {
        const { mirrors, run } = yield* setup;
        yield* run(setGoal({}));
        yield* run(setGoal({}));
        yield* run(showGoal());
        yield* run(updateGoal({}));
        yield* run(updateGoal({}));
        yield* run({
          method: "goal.update",
          parameters: {
            commandId: "command_lines",
            dod: [{ text: "Tests pass." }],
            expectedRevision: "2",
            sessionId: "session_01",
          },
        });
        yield* run(clearGoal({ expectedRevision: "3" }));
        expect(mirrors).toEqual([
          {
            actorId: expect.any(String),
            commandId: "command_set",
            revision: "1",
            sessionId: "session_01",
            text: "Ship the slice.",
          },
          {
            actorId: expect.any(String),
            commandId: "command_update",
            revision: "2",
            sessionId: "session_01",
            text: "Ship the slice and its docs.",
          },
          {
            actorId: expect.any(String),
            commandId: "command_clear",
            revision: "4",
            sessionId: "session_01",
          },
        ]);
      }),
  );
});
