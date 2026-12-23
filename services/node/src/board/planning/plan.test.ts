import { it } from "@effect/vitest";
import type { BoardPlanTask } from "@maiaos/protocol";
import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect } from "vitest";

import {
  AGENT,
  AT,
  claimResult,
  codeOf,
  DISABLED_AGENT,
  ELSEWHERE_AGENT,
  insertAgentSession,
  insertSession,
  OPERATOR,
  OTHER_AGENT,
  OTHER_WORKSPACE,
  refusalOf,
  send,
  sessionCaller,
  WORKSPACE,
} from "../testing/store.js";
import {
  claimTask,
  createTask,
  finishTask,
  planTasks,
  rowCount,
  showTask,
} from "../testing/task.js";
import { closeOpened, command, setup } from "../testing/thread.js";

afterEach(closeOpened);

const task = (
  key: string,
  path: string,
  needs?: readonly string[],
): BoardPlanTask => ({
  key,
  ...(needs === undefined ? {} : { needs }),
  path,
  text: `Do ${key}.`,
});

/**
 * Twenty tasks: `spec` fans out to `api`, `ui` and `db`; `tests` fans in
 * from them; `docs` needs `spec` and a task already on the board at another
 * path; `release` needs `tests` and `docs`; thirteen chores need nothing,
 * and the first belongs to the Agent `AGENT`.
 */
const twentyTasks = (existingTaskId: string): readonly BoardPlanTask[] => [
  task("spec", "dev/spec"),
  task("api", "dev/api", ["spec"]),
  task("ui", "dev/ui", ["spec"]),
  task("db", "dev/db", ["spec"]),
  task("docs", "docs", ["spec", existingTaskId]),
  task("tests", "qa", ["api", "ui", "db"]),
  task("release", "ops/release", ["tests", "docs"]),
  ...Array.from({ length: 13 }, (_, index) => ({
    ...task(`chore-${String(index + 1)}`, "chores"),
    ...(index === 0 ? { assignee: AGENT } : {}),
  })),
];

const replace = (
  tasks: readonly BoardPlanTask[],
  key: string,
  change: Partial<BoardPlanTask>,
): readonly BoardPlanTask[] =>
  tasks.map((item) => (item.key === key ? { ...item, ...change } : item));

/** The rows a refused plan must leave alone. */
const counts = (fixture: ReturnType<typeof setup>) =>
  (
    [
      "board_threads",
      "board_tasks",
      "board_task_needs",
      "command_receipts",
    ] as const
  ).map((table) => rowCount(fixture.database, table));

describe("board task plans", () => {
  it.effect(
    "creates a 20-task plan once, refuses a cycle or an unknown key before any write, and readies dependents in the settle that completes their last need",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const { database, store } = fixture;
        const existing = yield* createTask(store, { path: "infra/ci" });
        const plan = twentyTasks(existing.id);
        const before = counts(fixture);

        const refusals = yield* Effect.forEach(
          [
            replace(plan, "spec", { needs: ["release"] }),
            replace(plan, "docs", { needs: ["specs"] }),
            replace(plan, "api", { needs: ["spec", "task_missing"] }),
            [...plan.slice(0, 19), task("spec", "dev")],
            replace(plan, "ui", { text: "a".repeat(16_385) }),
          ],
          (tasks) => refusalOf(planTasks(store, tasks)),
        );
        expect(refusals.map(({ code }) => code)).toEqual([
          "board_plan_invalid",
          "board_plan_invalid",
          "board_plan_invalid",
          "board_plan_invalid",
          "board_limit_exceeded",
        ]);
        expect(refusals[0]?.message).toMatch(
          /^The plan contains a cycle through `(spec|api|ui|db|docs|tests|release)`\.$/u,
        );
        expect(refusals.slice(1).map(({ message }) => message)).toEqual([
          "Task `docs` needs `specs`, which is no key of the plan and no task on this Workspace's board.",
          "Task `api` needs `task_missing`, which is no key of the plan and no task on this Workspace's board.",
          "The plan contains duplicate client keys: `spec`.",
          "Task `ui`: A board message passes its messageBytes limit of 16384 (got 16385).",
        ]);
        expect(counts(fixture)).toEqual(before);

        const commandId = command();
        const created = yield* planTasks(store, plan, {
          as: "planner",
          commandId,
        });
        expect(created.delivery).toBe("new");
        expect(created.tasks).toHaveLength(20);
        expect(created.receipt.target.type).toBe("board");
        const byKey = new Map(created.tasks.map((item) => [item.key, item]));
        const idOf = (key: string): string => byKey.get(key)?.id ?? "";
        expect(
          created.tasks
            .filter(({ state }) => state === "ready")
            .map(({ key }) => key),
        ).toEqual([
          "spec",
          ...Array.from(
            { length: 13 },
            (_, index) => `chore-${String(index + 1)}`,
          ),
        ]);
        const after = counts(fixture);

        const replay = yield* planTasks(store, plan, {
          as: "planner",
          commandId,
        });
        expect(replay).toEqual({ ...created, delivery: "duplicate" });
        expect(
          yield* codeOf(
            planTasks(store, plan.slice(1), { as: "planner", commandId }),
          ),
        ).toBe("storage_conflict");
        expect(counts(fixture)).toEqual(after);

        expect(yield* showTask(store, idOf("docs"))).toMatchObject({
          author: {
            agent: "planner",
            kind: "session",
            via: OPERATOR.principal,
          },
          needs: [idOf("spec"), existing.id],
          path: "docs",
          state: "waiting",
        });
        expect(yield* showTask(store, idOf("chore-1"))).toMatchObject({
          assignee: AGENT,
          state: "ready",
        });

        const stateOf = (key: string) =>
          Effect.map(showTask(store, idOf(key)), ({ state }) => state);
        const states = (keys: readonly string[]) =>
          Effect.forEach(keys, stateOf);
        const ref = (key: string) => ({ id: idOf(key), revision: "1" });
        const at = DateTime.formatIso(yield* DateTime.now);

        yield* finishTask(store, ref("spec"));
        expect(yield* states(["api", "ui", "db", "docs"])).toEqual([
          "ready",
          "ready",
          "ready",
          "waiting",
        ]);
        expect((yield* showTask(store, idOf("api"))).updatedAt).toBe(at);
        yield* finishTask(store, existing);
        expect(yield* stateOf("docs")).toBe("ready");
        yield* finishTask(store, { id: idOf("api"), revision: "2" });
        yield* finishTask(store, { id: idOf("ui"), revision: "2" });
        expect(yield* stateOf("tests")).toBe("waiting");
        yield* finishTask(store, { id: idOf("db"), revision: "2" });
        expect(yield* stateOf("tests")).toBe("ready");
        yield* finishTask(store, { id: idOf("tests"), revision: "2" });
        expect(yield* stateOf("release")).toBe("waiting");
        yield* TestClock.adjust("1 minute");
        yield* finishTask(store, { id: idOf("docs"), revision: "2" });
        const release = yield* showTask(store, idOf("release"));
        expect(release).toMatchObject({ revision: "2", state: "ready" });
        expect(Date.parse(release.updatedAt) - Date.parse(at)).toBe(60_000);
        expect(rowCount(database, "board_tasks")).toBe(21);
      }),
  );

  it.effect(
    "keeps an assigned task for the Sessions of its Agent: never the operator, a plain worker, another Agent's Session or `as`",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        insertSession(database, "session_01");
        insertAgentSession(database, "session_02", AGENT);
        insertAgentSession(database, "session_03", OTHER_AGENT);
        const worker = sessionCaller("session_01");
        const reviewer = sessionCaller("session_02");
        const other = sessionCaller("session_03");
        const created = yield* planTasks(store, [
          { ...task("review", "review"), assignee: AGENT },
          { ...task("build", "build"), assignee: OTHER_AGENT },
        ]);
        const [review] = created.tasks;
        const reviewRef = { id: review?.id ?? "", revision: "1" };
        const refused = {
          code: "board_task_assigned",
          message: `The task is kept for the Agent ${AGENT}; only a Session of that Agent may claim it.`,
        };
        const attempts = [
          claimTask(store, reviewRef),
          claimTask(store, reviewRef, { as: AGENT }),
          claimTask(store, reviewRef, { caller: worker }),
          claimTask(store, reviewRef, { as: AGENT, caller: worker }),
          claimTask(store, reviewRef, { as: AGENT, caller: other }),
        ];
        expect(yield* Effect.forEach(attempts, refusalOf)).toEqual(
          attempts.map(() => refused),
        );
        const readyClaim = (
          path: string,
          input: { readonly as?: string; readonly caller?: typeof worker },
        ) =>
          send(store, input.caller ?? OPERATOR, {
            method: "board.task.claim",
            parameters: {
              ...(input.as === undefined ? {} : { as: input.as }),
              commandId: command(),
              path,
              workspaceId: WORKSPACE,
            },
          });
        expect(
          yield* Effect.forEach(
            [
              readyClaim("review", { as: AGENT }),
              readyClaim("review", { as: AGENT, caller: worker }),
              readyClaim("review", { as: AGENT, caller: other }),
              readyClaim("build", { caller: reviewer }),
            ],
            codeOf,
          ),
        ).toEqual([
          "board_no_ready_task",
          "board_no_ready_task",
          "board_no_ready_task",
          "board_no_ready_task",
        ]);
        expect(yield* showTask(store, reviewRef.id)).toMatchObject({
          revision: "1",
          state: "ready",
        });
        const claimed = claimResult(
          yield* readyClaim("review", { as: "builder", caller: reviewer }),
        );
        expect(claimed.task).toMatchObject({
          assignee: AGENT,
          claim: {
            claimant: {
              agent: "builder",
              kind: "session",
              sessionId: "session_02",
            },
          },
          id: reviewRef.id,
          revision: "2",
        });
        expect(claimed.receipt.aggregateRevision).toBe("2");
      }),
  );

  it.effect("lets a Session of the assigned Agent claim the task by id", () =>
    Effect.gen(function* () {
      const { database, store } = setup();
      insertAgentSession(database, "session_01", AGENT);
      const created = yield* planTasks(store, [
        { ...task("build", "build"), assignee: AGENT },
      ]);
      const claimed = yield* claimTask(
        store,
        { id: created.tasks[0]?.id ?? "", revision: "1" },
        { caller: sessionCaller("session_01") },
      );
      expect(claimed.task).toMatchObject({
        claim: { claimant: { agent: "worker", sessionId: "session_01" } },
        state: "claimed",
      });
    }),
  );

  it.effect(
    "refuses a plan that assigns a task to no active Agent of the Workspace's Project, naming it",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const before = counts(fixture);
        const unknown = `agent_${"d".repeat(32)}`;
        const refusals = yield* Effect.forEach(
          [unknown, ELSEWHERE_AGENT],
          (assignee) =>
            refusalOf(
              planTasks(fixture.store, [
                task("first", "dev"),
                { ...task("second", "dev"), assignee },
              ]),
            ),
        );
        expect(refusals).toEqual(
          [unknown, ELSEWHERE_AGENT].map((assignee) => ({
            code: "board_plan_invalid",
            message: `Task \`second\`: The Agent ${assignee} is no Agent of this Workspace's Project.`,
          })),
        );
        expect(counts(fixture)).toEqual(before);
        expect(
          yield* refusalOf(
            planTasks(fixture.store, [
              { ...task("only", "dev"), assignee: DISABLED_AGENT },
            ]),
          ),
        ).toEqual({
          code: "board_plan_invalid",
          message: `Task \`only\`: The Agent ${DISABLED_AGENT} is disabled, so none of its Sessions can claim the task.`,
        });
        expect(counts(fixture)).toEqual(before);
      }),
  );

  it.effect(
    "starts a plan task ready only when every need, on the board or in the plan, has completed",
    () =>
      Effect.gen(function* () {
        const { store } = setup();
        const open = yield* createTask(store);
        const done = yield* createTask(store);
        yield* finishTask(store, done);
        const created = yield* planTasks(store, [
          task("open-only", "dev", [open.id]),
          task("done-only", "dev", [done.id]),
          task("done-and-open", "dev", [done.id, open.id]),
          task("first", "dev"),
          task("done-and-key", "dev", [done.id, "first"]),
        ]);
        expect(created.tasks.map(({ key, state }) => [key, state])).toEqual([
          ["open-only", "waiting"],
          ["done-only", "ready"],
          ["done-and-open", "waiting"],
          ["first", "ready"],
          ["done-and-key", "waiting"],
        ]);
      }),
  );

  it.effect(
    "refuses a key that is the id of a thread on the Workspace's board, so a need names one task alone",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const { store } = fixture;
        const existing = yield* createTask(store);
        const elsewhere = yield* planTasks(store, [task("other", "dev")], {
          workspaceId: OTHER_WORKSPACE,
        });
        const before = counts(fixture);
        expect(
          yield* refusalOf(
            planTasks(store, [
              task(existing.id, "dev"),
              task("after", "dev", [existing.id]),
            ]),
          ),
        ).toEqual({
          code: "board_plan_invalid",
          message: `The key \`${existing.id}\` is the id of a thread on this Workspace's board; choose another key.`,
        });
        expect(counts(fixture)).toEqual(before);
        const otherId = elsewhere.tasks[0]?.id ?? "";
        const created = yield* planTasks(store, [task(otherId, "dev")]);
        expect(created.tasks.map(({ key }) => key)).toEqual([otherId]);
      }),
  );

  it.effect(
    "refuses a need on a Run ledger task, a plain thread or another Workspace's task, and a Session's plan for another Workspace",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const { database, store } = fixture;
        database.exec(`
          INSERT INTO run_ledgers(run_id, workspace_id, task_count, created_at)
            VALUES ('run_01', '${WORKSPACE}', 1, '${AT}');
          INSERT INTO run_ledger_tasks(task_id, run_id, client_key, objective, revision, created_at, updated_at)
            VALUES ('task_ledger', 'run_01', 'a', 'Plan the work.', 1, '${AT}', '${AT}');`);
        yield* showTask(store, "task_ledger");
        const thread = yield* send(store, OPERATOR, {
          method: "board.message.post",
          parameters: {
            commandId: command(),
            path: "dev",
            text: "A thread, not a task.",
            workspaceId: WORKSPACE,
          },
        });
        const elsewhere = yield* planTasks(store, [task("other", "dev")], {
          workspaceId: OTHER_WORKSPACE,
        });
        const before = counts(fixture);
        expect(
          yield* refusalOf(
            planTasks(store, [task("a", "dev", ["task_ledger"])]),
          ),
        ).toEqual({
          code: "board_plan_invalid",
          message:
            "Task `a` needs `task_ledger`, a Run ledger task; a board task cannot wait on it.",
        });
        const notTasks = [
          thread.method === "board.message.post" ? thread.thread.id : "",
          elsewhere.tasks[0]?.id ?? "",
        ];
        const refusals = yield* Effect.forEach(notTasks, (need) =>
          refusalOf(planTasks(store, [task("a", "dev", [need])])),
        );
        expect(refusals).toEqual(
          notTasks.map((need) => ({
            code: "board_plan_invalid",
            message: `Task \`a\` needs \`${need}\`, which is no key of the plan and no task on this Workspace's board.`,
          })),
        );
        expect(
          yield* codeOf(
            planTasks(store, [task("a", "dev")], {
              caller: sessionCaller("session_01", "workspace_02"),
            }),
          ),
        ).toBe("role_denied");
        expect(counts(fixture)).toEqual(before);
      }),
  );
});
