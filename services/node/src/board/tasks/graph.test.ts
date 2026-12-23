import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { afterEach, describe, expect } from "vitest";

import type { BoardStore } from "../store/index.js";
import {
  expectMethod,
  OPERATOR,
  refusalOf,
  send,
  WORKSPACE,
} from "../testing/store.js";
import { createTask, planTasks, rowCount } from "../testing/task.js";
import { closeOpened, command, posted, setup } from "../testing/thread.js";

afterEach(closeOpened);

type TaskRef = { readonly id: string; readonly revision: string };

const replaceNeeds = (
  store: BoardStore,
  task: TaskRef,
  needs: readonly string[],
) =>
  Effect.map(
    send(store, OPERATOR, {
      method: "board.task.needs.replace",
      parameters: {
        commandId: command(),
        expectedRevision: task.revision,
        needs,
        taskId: task.id,
      },
    }),
    (result) => expectMethod(result, "board.task.needs.replace").task,
  );

const promote = (
  store: BoardStore,
  threadId: string,
  needs: readonly string[],
) =>
  Effect.map(
    send(store, OPERATOR, {
      method: "board.task.promote",
      parameters: {
        commandId: command(),
        needs,
        threadId,
        workspaceId: WORKSPACE,
      },
    }),
    (result) => expectMethod(result, "board.task.promote").task,
  );

/** `length` tasks created one after another, each needing the one before. */
const chain = (store: BoardStore, length: number) => {
  const tasks: TaskRef[] = [];
  return Effect.as(
    Effect.forEach(Array.from({ length }), () =>
      Effect.map(
        Effect.suspend(() => {
          const previous = tasks.at(-1);
          return createTask(
            store,
            previous === undefined ? {} : { needs: [previous.id] },
          );
        }),
        (task) => tasks.push(task),
      ),
    ),
    tasks,
  );
};

/** An edge written past the check, as a graph made before it could hold. */
const legacyNeed = (
  database: DatabaseSync,
  taskId: string,
  neededTaskId: string,
): void => {
  database
    .prepare(
      `INSERT INTO board_task_needs(task_id, needed_task_id, position)
       VALUES (:taskId, :neededTaskId,
         (SELECT count(*) FROM board_task_needs WHERE task_id = :taskId))`,
    )
    .run({ neededTaskId, taskId });
};

/** `length` loose tasks joined past the check into one chain, each needing the one before. */
const legacyChain = (
  database: DatabaseSync,
  store: BoardStore,
  length: number,
) =>
  Effect.map(
    Effect.forEach(Array.from({ length }), () => createTask(store)),
    (tasks) => {
      tasks.slice(1).forEach((task, index) => {
        legacyNeed(database, task.id, tasks[index]?.id ?? "");
      });
      return tasks;
    },
  );

const at = (tasks: readonly TaskRef[], index: number): TaskRef => {
  const task = tasks.at(index);
  if (task === undefined) throw new Error("Expected a task.");
  return task;
};

const DEEP = {
  code: "board_needs_invalid",
  message: "The board's task graph exceeds the maximum depth of 8 tasks.",
};

describe("board task graph bounds", () => {
  it.effect(
    "refuses a create, promote or plan that would make a ninth task deep, so no 10-task chain forms",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const { database, store } = fixture;
        const eight = yield* chain(store, 8);
        const top = eight.at(-1) ?? { id: "", revision: "" };
        const thread = yield* posted(store);
        const before = rowCount(database, "board_tasks");
        const refusals = yield* Effect.forEach(
          [
            createTask(store, { needs: [top.id] }),
            promote(store, thread.thread.id, [top.id]),
          ],
          refusalOf,
        );
        expect(refusals).toEqual([DEEP, DEEP]);
        expect(
          yield* refusalOf(
            planTasks(store, [
              { key: "next", needs: [top.id], path: "dev", text: "Next." },
            ]),
          ),
        ).toEqual({
          code: "board_plan_invalid",
          message: "The plan exceeds the maximum depth of 8 tasks.",
        });
        expect(rowCount(database, "board_tasks")).toBe(before);
        const kept = yield* replaceNeeds(store, top, [eight.at(-2)?.id ?? ""]);
        expect(kept.revision).toBe("2");
      }),
  );

  it.effect(
    "accepts a needs replace that keeps its needs on a deeper graph made before the check, and refuses one that adds a need",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const lower = yield* chain(store, 5);
        const upper = yield* chain(store, 5);
        const [bottom] = lower;
        const [joint] = upper;
        const lowerTop = lower.at(-1);
        const upperTop = upper.at(-1);
        if (!bottom || !joint || !lowerTop || !upperTop)
          throw new Error("Expected two chains.");
        legacyNeed(database, joint.id, lowerTop.id);
        const unchanged = yield* replaceNeeds(store, joint, [lowerTop.id]);
        expect(unchanged).toMatchObject({ revision: "2", state: "waiting" });
        const head = yield* replaceNeeds(store, upperTop, [
          upper.at(-2)?.id ?? "",
        ]);
        expect(head.revision).toBe("2");
        const loose = yield* createTask(store);
        expect(
          yield* refusalOf(replaceNeeds(store, bottom, [loose.id])),
        ).toEqual(DEEP);
      }),
  );

  it.effect(
    "refuses a ninth dependent of a task across creates, promotes, plans and needs changes",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const base = yield* createTask(store);
        const dependents = yield* Effect.forEach(
          Array.from({ length: 8 }),
          () => createTask(store, { needs: [base.id] }),
        );
        const loose = yield* createTask(store);
        const thread = yield* posted(store);
        const crowded = {
          code: "board_needs_invalid",
          message: `The board's task graph gives \`${base.id}\` more than 8 direct dependents.`,
        };
        const refusals = yield* Effect.forEach(
          [
            createTask(store, { needs: [base.id] }),
            promote(store, thread.thread.id, [base.id]),
            replaceNeeds(store, loose, [base.id]),
          ],
          refusalOf,
        );
        expect(refusals).toEqual([crowded, crowded, crowded]);
        expect(
          yield* refusalOf(
            planTasks(store, [
              { key: "more", needs: [base.id], path: "dev", text: "More." },
            ]),
          ),
        ).toEqual({
          code: "board_plan_invalid",
          message: `The plan gives \`${base.id}\` more than 8 direct dependents.`,
        });
        const [first] = dependents;
        if (!first) throw new Error("Expected dependents.");
        const same = yield* replaceNeeds(store, first, [base.id]);
        expect(same.revision).toBe("2");
        legacyNeed(database, loose.id, base.id);
        const kept = yield* replaceNeeds(store, loose, [base.id]);
        expect(kept.needs).toEqual([base.id]);
      }),
  );

  it.effect(
    "refuses a cycle that runs through a promoted task's need, before any write",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const need = yield* createTask(store);
        const thread = yield* posted(store);
        const promoted = yield* promote(store, thread.thread.id, [need.id]);
        const before = rowCount(database, "board_task_needs");
        expect(
          yield* refusalOf(replaceNeeds(store, need, [promoted.id])),
        ).toEqual({
          code: "board_needs_invalid",
          message: `The board's task graph contains a cycle through \`${need.id}\`.`,
        });
        expect(rowCount(database, "board_task_needs")).toBe(before);
      }),
  );
  it.effect(
    "refuses a cycle on a graph made before the check, however far below the new need the task is",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const chain19 = yield* legacyChain(database, store, 19);
        const middle = at(chain19, 9);
        const before = rowCount(database, "board_task_needs");
        expect(
          yield* refusalOf(replaceNeeds(store, middle, [at(chain19, 18).id])),
        ).toEqual({
          code: "board_needs_invalid",
          message: `The board's task graph contains a cycle through \`${middle.id}\`.`,
        });
        expect(rowCount(database, "board_task_needs")).toBe(before);
      }),
  );

  it.effect(
    "refuses a needs swap that would deepen a graph made before the check past the bound",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const upper = yield* legacyChain(database, store, 10);
        const middle = yield* legacyChain(database, store, 9);
        const longer = yield* legacyChain(database, store, 14);
        const task = at(upper, 0);
        legacyNeed(database, task.id, at(middle, -1).id);
        expect(
          yield* refusalOf(replaceNeeds(store, task, [at(longer, -1).id])),
        ).toEqual(DEEP);
      }),
  );

  it.effect(
    "accepts a needs replace to a subset, or to none, on a graph made before the check past both bounds",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const upper = yield* legacyChain(database, store, 10);
        const lower = yield* legacyChain(database, store, 10);
        const crowded = yield* createTask(store);
        const dependents = yield* Effect.forEach(
          Array.from({ length: 9 }),
          () => createTask(store),
        );
        dependents.forEach((dependent) => {
          legacyNeed(database, dependent.id, crowded.id);
        });
        const task = at(upper, 0);
        legacyNeed(database, task.id, at(lower, -1).id);
        legacyNeed(database, task.id, crowded.id);
        const subset = yield* replaceNeeds(store, task, [at(lower, -1).id]);
        expect(subset.needs).toEqual([at(lower, -1).id]);
        const none = yield* replaceNeeds(store, subset, []);
        expect(none.revision).toBe("3");
        expect(none.needs ?? []).toEqual([]);
        const kept = yield* replaceNeeds(store, at(dependents, 0), [
          crowded.id,
        ]);
        expect(kept.needs).toEqual([crowded.id]);
      }),
  );
});
