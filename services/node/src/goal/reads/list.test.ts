import { it } from "@effect/vitest";
import { goalListResultSchema } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  insertSession,
  makeGoalTestStore,
  setGoal,
  transitionGoal,
} from "../testing/store-fixture.js";

import { listGoals } from "./list.js";

/** `session_lead` with the child `session_child`, and `session_worker` with the child `session_helper`, each with a goal. */
const family = Effect.gen(function* () {
  const store = yield* makeGoalTestStore;
  const sessions = [
    "session_lead",
    "session_child",
    "session_worker",
    "session_helper",
  ];
  sessions.forEach((sessionId) => {
    insertSession(store.database, sessionId);
  });
  store.database.exec(
    `INSERT INTO session_lineage(session_id, role, depth) VALUES ('session_lead', 'orchestrator', 1), ('session_worker', 'worker', 1);
     INSERT INTO session_lineage(session_id, role, parent_session_id, depth)
       VALUES ('session_child', 'worker', 'session_lead', 2), ('session_helper', 'worker', 'session_worker', 2);`,
  );
  yield* Effect.forEach(sessions, (sessionId) =>
    store.run(setGoal({ commandId: `command_${sessionId}`, sessionId })),
  );
  return store;
});

const sessionsOf = (result: ReturnType<typeof listGoals>) =>
  result.items.map(({ sessionId }) => sessionId).toSorted();

describe("goal.list", () => {
  it.effect(
    "lists every goal for a person, its own and its children's for an orchestrator, its own for a worker",
    () =>
      Effect.gen(function* () {
        const { database } = yield* family;
        const parameters = { projectId: "project_01" };
        const person = listGoals(database, { kind: "person" }, parameters);
        expect(goalListResultSchema.parse(person)).toEqual(person);
        expect(sessionsOf(person)).toEqual([
          "session_child",
          "session_helper",
          "session_lead",
          "session_worker",
        ]);
        expect(
          sessionsOf(
            listGoals(
              database,
              {
                kind: "session",
                role: "orchestrator",
                sessionId: "session_lead",
              },
              parameters,
            ),
          ),
        ).toEqual(["session_child", "session_lead"]);
        expect(
          sessionsOf(
            listGoals(
              database,
              { kind: "session", role: "worker", sessionId: "session_worker" },
              parameters,
            ),
          ),
        ).toEqual(["session_worker"]);
      }),
  );

  it.effect(
    "keeps one state, honours the limit and refuses an unknown Project",
    () =>
      Effect.gen(function* () {
        const store = yield* family;
        yield* store.run(
          transitionGoal({
            commandId: "command_done",
            expectedRevision: "1",
            sessionId: "session_child",
            state: "blocked",
          }),
        );
        const reader = { kind: "person" } as const;
        expect(
          sessionsOf(
            listGoals(store.database, reader, {
              projectId: "project_01",
              state: "blocked",
            }),
          ),
        ).toEqual(["session_child"]);
        expect(
          listGoals(store.database, reader, {
            limit: 2,
            projectId: "project_01",
          }).items,
        ).toHaveLength(2);
        expect(() =>
          listGoals(store.database, reader, { projectId: "project_missing" }),
        ).toThrow(expect.objectContaining({ code: "resource_not_found" }));
      }),
  );
});

describe("goal.list through the goal store", () => {
  it.effect(
    "lists every goal for the person and refuses a Session acting through the store, whose reach it does not know",
    () =>
      Effect.gen(function* () {
        const store = yield* family;
        const request = {
          method: "goal.list",
          parameters: { projectId: "project_01" },
        } as const;
        const listed = yield* store.run(request);
        expect(listed.method === "goal.list" ? listed.items.length : 0).toBe(4);
        const refused = yield* Effect.flip(
          store.operations.executeGoalRequest(
            "actor_local_user",
            request,
            "session_lead",
          ),
        );
        expect(refused.code).toBe("role_denied");
      }),
  );
});
