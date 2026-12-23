import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import {
  GOAL_STATES,
  goalMarkResultSchema,
  goalShowResultSchema,
  goalTransitionResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { spendGoalBudget } from "./mutations/index.js";
import { goalDeliveryFor } from "./reads/index.js";
import type { GoalResult } from "./records/index.js";
import {
  absent,
  clearGoal,
  insertSession,
  makeGoalTestStore,
  markGoal,
  OPERATOR,
  setGoal,
  showGoal,
  transitionGoal,
} from "./testing/store-fixture.js";

const START = Date.parse("2026-11-26T10:00:00.000Z");
const PARENT = "actor_session_parent";
const DOD = [{ text: "Tests pass." }, { text: "Docs updated." }];

const withDod = (
  input: Parameters<typeof setGoal>[0] & {
    readonly budget?: { readonly limit: number; readonly unit: "turns" };
  } = {},
) => {
  const { budget, ...rest } = input;
  const base = setGoal(rest);
  return {
    ...base,
    parameters: {
      ...base.parameters,
      dod: DOD,
      ...(budget === undefined ? {} : { budget }),
    },
  } as const;
};

const goalOf = (result: GoalResult) => {
  if (!("goal" in result) || result.goal === null)
    throw new Error("The result carries no goal.");
  return result.goal;
};

const goalEvents = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT payload_json AS payload FROM domain_events WHERE event_type = 'goal.changed' ORDER BY event_id",
    )
    .all()
    .map((row) => JSON.parse(String(row.payload)) as Record<string, unknown>);

const stored = Effect.gen(function* () {
  yield* TestClock.setTime(START);
  return yield* makeGoalTestStore;
});

describe("a goal's numbered definition of done", () => {
  it.effect(
    "sets the lines numbered from 1, open, and shows them with the state and budget",
    () =>
      Effect.gen(function* () {
        const { run } = yield* stored;
        yield* run(withDod({ budget: { limit: 3, unit: "turns" } }));
        const shown = goalShowResultSchema.parse(yield* run(showGoal()));
        expect(shown.goal).toMatchObject({
          budget: { limit: 3, unit: "turns", used: 0 },
          dod: [
            { done: absent, line: 1, text: "Tests pass." },
            { done: absent, line: 2, text: "Docs updated." },
          ],
          revision: "1",
          state: "active",
        });
      }),
  );

  it.effect(
    "marks a line done with its evidence and the actor, once, and names the line in the event",
    () =>
      Effect.gen(function* () {
        const { database, operations } = yield* stored;
        yield* operations.executeGoalRequest(OPERATOR, withDod());
        const marked = goalMarkResultSchema.parse(
          yield* operations.executeGoalRequest(
            PARENT,
            markGoal({
              evidence: "pull request 548",
              expectedRevision: "1",
              line: 2,
            }),
          ),
        );
        expect(marked.goal.dod).toEqual([
          { done: absent, line: 1, text: "Tests pass." },
          {
            done: {
              at: "2026-11-26T10:00:00.000Z",
              by: PARENT,
              evidence: "pull request 548",
            },
            line: 2,
            text: "Docs updated.",
          },
        ]);
        expect(marked.receipt).toMatchObject({ actorId: PARENT });
        expect(goalEvents(database).at(-1)).toEqual({
          change: "marked",
          digest: marked.goal.digest,
          line: 2,
          previousRevision: "1",
          revision: "2",
          sessionId: "session_01",
        });
        const again = yield* Effect.flip(
          operations.executeGoalRequest(
            PARENT,
            markGoal({ commandId: "again", expectedRevision: "2", line: 2 }),
          ),
        );
        expect(again).toMatchObject({
          code: "storage_conflict",
          message: "Definition-of-done line 2 is already done.",
        });
        const missing = yield* Effect.flip(
          operations.executeGoalRequest(
            PARENT,
            markGoal({ commandId: "missing", expectedRevision: "2", line: 3 }),
          ),
        );
        expect(missing).toMatchObject({ code: "resource_not_found" });
      }),
  );

  it.effect(
    "refuses every change a Session makes to its own goal, in the store, and writes nothing",
    () =>
      Effect.gen(function* () {
        const { database, operations } = yield* stored;
        yield* operations.executeGoalRequest(OPERATOR, withDod());
        const self = "actor_session_01";
        const attempts = [
          markGoal({ expectedRevision: "1", line: 1 }),
          transitionGoal({ expectedRevision: "1", state: "done" }),
          clearGoal({}),
        ] as const;
        const refused = yield* Effect.forEach(attempts, (request) =>
          Effect.flip(
            operations.executeGoalRequest(self, request, "session_01"),
          ),
        );
        expect(refused.map(({ code, message }) => [code, message])).toEqual(
          attempts.map(() => [
            "role_denied",
            "A Session never changes its own goal; its parent or a person does.",
          ]),
        );
        const shown = goalShowResultSchema.parse(
          yield* operations.executeGoalRequest(OPERATOR, showGoal()),
        );
        expect(shown.goal?.dod.filter(({ done }) => done !== null)).toEqual([]);
        expect(goalEvents(database)).toHaveLength(1);
      }),
  );
});

describe("a goal's states", () => {
  it.effect(
    "pauses, blocks and resumes an open goal and ends it done once every line has evidence",
    () =>
      Effect.gen(function* () {
        const { run } = yield* stored;
        yield* run(withDod());
        const moves = [
          ["paused", "1"],
          ["blocked", "2"],
          ["active", "3"],
        ] as const;
        const states = yield* Effect.forEach(moves, ([state, revision]) =>
          Effect.map(
            run(transitionGoal({ expectedRevision: revision, state })),
            (result) => goalTransitionResultSchema.parse(result).goal.state,
          ),
        );
        expect(states).toEqual(["paused", "blocked", "active"]);
        const early = yield* Effect.flip(
          run(transitionGoal({ expectedRevision: "4", state: "done" })),
        );
        expect(early).toMatchObject({
          code: "storage_conflict",
          message:
            "The goal is not done: definition-of-done line 1, 2 has no evidence yet.",
        });
        yield* run(markGoal({ expectedRevision: "4", line: 1 }));
        yield* run(markGoal({ expectedRevision: "5", line: 2 }));
        const done = yield* run(
          transitionGoal({ expectedRevision: "6", state: "done" }),
        );
        expect(goalOf(done)).toMatchObject({ revision: "7", state: "done" });
      }),
  );

  it.effect(
    "moves no ended goal again and refuses a move its state does not allow",
    () =>
      Effect.gen(function* () {
        const { run } = yield* stored;
        yield* run(withDod());
        yield* run(transitionGoal({ expectedRevision: "1", state: "paused" }));
        const fromPaused = yield* Effect.flip(
          run(transitionGoal({ expectedRevision: "2", state: "done" })),
        );
        expect(fromPaused).toMatchObject({
          code: "storage_conflict",
          message: "A goal does not move from paused to done.",
        });
        const same = yield* Effect.flip(
          run(transitionGoal({ expectedRevision: "2", state: "paused" })),
        );
        expect(same).toMatchObject({ code: "storage_conflict" });
        yield* run(
          transitionGoal({ expectedRevision: "2", state: "cancelled" }),
        );
        const ended = yield* Effect.forEach(
          [
            transitionGoal({ expectedRevision: "3", state: "active" }),
            markGoal({ expectedRevision: "3", line: 1 }),
          ],
          (request) => Effect.flip(run(request)),
        );
        expect(ended.map(({ message }) => message)).toEqual([
          "The goal ended (cancelled); clear it and set a new one.",
          "The goal ended (cancelled); clear it and set a new one.",
        ]);
      }),
  );

  it.effect("refuses budget as a move: only the Node reaches it", () =>
    Effect.gen(function* () {
      const { run } = yield* stored;
      yield* run(withDod());
      const forged = {
        method: "goal.transition",
        parameters: {
          commandId: "command_forged",
          expectedRevision: "1",
          sessionId: "session_01",
          state: "budget",
        },
      };
      const refused = yield* Effect.flip(
        run(forged as unknown as Parameters<typeof run>[0]),
      );
      expect(refused).toMatchObject({ code: "frame_invalid" });
    }),
  );

  it.effect("reaches each of the seven states", () =>
    Effect.gen(function* () {
      const { database, run } = yield* stored;
      const seen = new Set<string>();
      const note = (result: GoalResult) => {
        seen.add(goalOf(result).state);
        return goalOf(result).revision;
      };
      /** Sets a fresh goal at `revision` (after a clear), moves it through `states`, then clears it. */
      const cycle = (
        revision: string,
        states: readonly Parameters<typeof transitionGoal>[0]["state"][],
        budget?: number,
      ) =>
        Effect.gen(function* () {
          let current = note(
            yield* run(
              withDod({
                commandId: `command_set_${revision}`,
                ...(budget === undefined
                  ? {}
                  : { budget: { limit: budget, unit: "turns" as const } }),
              }),
            ),
          );
          const markAll = (at: string) =>
            Effect.reduce(
              [1, 2],
              () => at,
              (revisionAt: string, line) =>
                run(markGoal({ expectedRevision: revisionAt, line })).pipe(
                  Effect.map(note),
                ),
            );
          const start = current;
          current = yield* Effect.reduce(
            states,
            () => start,
            (at: string, state) =>
              (state === "done" ? markAll(at) : Effect.succeed(at)).pipe(
                Effect.flatMap((ready) =>
                  run(transitionGoal({ expectedRevision: ready, state })),
                ),
                Effect.map(note),
              ),
          );
          if (budget !== undefined) {
            const spent = Array.from({ length: budget + 1 }, () =>
              spendGoalBudget(
                database,
                "session_01",
                "2026-11-26T10:00:00.000Z",
              ),
            );
            expect(spent.at(-1)).toBe("exhausted");
            const shown = yield* run(showGoal());
            current = note(shown);
          }
          yield* run(
            clearGoal({
              commandId: `command_clear_${current}`,
              expectedRevision: current,
            }),
          );
          return (BigInt(current) + 1n).toString();
        });
      let revision = "0";
      revision = yield* cycle(revision, [
        "paused",
        "blocked",
        "active",
        "done",
      ]);
      revision = yield* cycle(revision, ["failed"]);
      revision = yield* cycle(revision, ["cancelled"]);
      yield* cycle(revision, [], 1);
      expect([...seen].sort()).toEqual([...GOAL_STATES].sort());
    }),
  );
});

describe("a goal's budget", () => {
  it.effect(
    "counts each turn up to the limit, then moves the goal to budget once with its own event",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* stored;
        yield* run(withDod({ budget: { limit: 2, unit: "turns" } }));
        const at = "2026-11-26T10:00:00.000Z";
        const spends = [1, 2, 3, 4].map(() =>
          spendGoalBudget(database, "session_01", at),
        );
        expect(spends).toEqual(["spent", "spent", "exhausted", "exhausted"]);
        const shown = goalShowResultSchema.parse(yield* run(showGoal()));
        expect(shown.goal).toMatchObject({
          budget: { limit: 2, unit: "turns", used: 2 },
          revision: "2",
          state: "budget",
        });
        expect(goalEvents(database).at(-1)).toEqual({
          change: "transitioned",
          digest: shown.goal?.digest,
          previousRevision: "1",
          revision: "2",
          sessionId: "session_01",
          state: "budget",
        });
        expect(goalEvents(database)).toHaveLength(2);
        const after = yield* Effect.flip(
          run(transitionGoal({ expectedRevision: "2", state: "active" })),
        );
        expect(after).toMatchObject({ code: "storage_conflict" });
      }),
  );

  it.effect("counts nothing without a budget or once the goal ended", () =>
    Effect.gen(function* () {
      const { database, run } = yield* stored;
      const at = "2026-11-26T10:00:00.000Z";
      expect(spendGoalBudget(database, "session_01", at)).toBe("none");
      yield* run(withDod());
      expect(spendGoalBudget(database, "session_01", at)).toBe("none");
      yield* run(clearGoal({}));
      yield* run(
        withDod({
          budget: { limit: 1, unit: "turns" },
          commandId: "command_budget",
        }),
      );
      yield* run(transitionGoal({ expectedRevision: "3", state: "failed" }));
      expect(spendGoalBudget(database, "session_01", at)).toBe("none");
    }),
  );
});

const turns = (limit: number) => ({ limit, unit: "turns" as const });

const wider = {
  code: "session_spawn_wider",
  message:
    "A child Session's goal budget cannot exceed its parent's remaining turns.",
};

/** The parent `session_parent` with a goal of `limit` turns and `used` of them spent, and children `child_a` to `child_c`. */
const withParent = (limit?: number, used = 0) =>
  Effect.gen(function* () {
    const store = yield* stored;
    ["session_parent", "child_a", "child_b", "child_c"].forEach((id) => {
      insertSession(store.database, id);
    });
    yield* store.run(
      withDod({
        ...(limit === undefined ? {} : { budget: turns(limit) }),
        commandId: "command_parent_goal",
        sessionId: "session_parent",
      }),
    );
    Array.from({ length: used }).forEach(() => {
      spendGoalBudget(
        store.database,
        "session_parent",
        "2026-11-26T10:00:00.000Z",
      );
    });
    const asParent = (sessionId: string, budget?: number) =>
      store.operations.executeGoalRequest(
        PARENT,
        withDod({
          ...(budget === undefined ? {} : { budget: turns(budget) }),
          commandId: `command_${sessionId}`,
          sessionId,
        }),
        "session_parent",
      );
    return { ...store, asParent };
  });

describe("a child's goal budget under its parent's (D-363)", () => {
  it.effect(
    "refuses a limit above the parent's remaining turns, and no budget, then admits each child up to it",
    () =>
      Effect.gen(function* () {
        const { asParent, database } = yield* withParent(50, 45);
        expect(yield* Effect.flip(asParent("child_a", 6))).toMatchObject(wider);
        expect(yield* Effect.flip(asParent("child_b"))).toMatchObject(wider);
        expect(
          database
            .prepare(
              "SELECT count(*) AS n FROM session_goals WHERE session_id LIKE 'child_%'",
            )
            .get()?.n,
        ).toBe(0);
        expect(goalOf(yield* asParent("child_a", 5)).budget).toMatchObject(
          turns(5),
        );
        expect(goalOf(yield* asParent("child_b", 5)).budget).toMatchObject(
          turns(5),
        );
      }),
  );

  it.effect("refuses any child limit once the parent has 0 turns left", () =>
    Effect.gen(function* () {
      const { asParent } = yield* withParent(1, 1);
      expect(yield* Effect.flip(asParent("child_a", 1))).toMatchObject(wider);
    }),
  );

  it.effect("caps neither a parent without a budget nor a person", () =>
    Effect.gen(function* () {
      const { asParent, run } = yield* withParent();
      expect(goalOf(yield* asParent("child_a", 10_000)).budget).toMatchObject(
        turns(10_000),
      );
      expect(goalOf(yield* asParent("child_b")).budget).toBe(absent);
      const person = yield* run(
        withDod({
          budget: turns(1000),
          commandId: "command_person",
          sessionId: "child_c",
        }),
      );
      expect(goalOf(person).budget).toMatchObject(turns(1000));
    }),
  );

  it.effect("caps no person under a budgeted parent", () =>
    Effect.gen(function* () {
      const { run } = yield* withParent(2);
      const person = yield* run(
        withDod({
          budget: turns(1000),
          commandId: "command_person",
          sessionId: "child_c",
        }),
      );
      expect(goalOf(person).budget).toMatchObject(turns(1000));
    }),
  );
});

describe("what the agent receives", () => {
  it.effect(
    "leads with the lines, which ones are done and a state other than active",
    () =>
      Effect.gen(function* () {
        const { operations, run } = yield* stored;
        yield* run(withDod());
        yield* run(markGoal({ expectedRevision: "1", line: 1 }));
        yield* run(transitionGoal({ expectedRevision: "2", state: "paused" }));
        const record = yield* operations.readSessionGoal("session_01");
        expect(goalDeliveryFor(record, "1")).toEqual({
          block:
            '<maia-goal revision="3" version="1" state="paused">\nShip the slice.\n<maia-dod>\n1. [x] Tests pass.\n2. [ ] Docs updated.\n</maia-dod>\n</maia-goal>',
          revision: "3",
        });
      }),
  );
});
