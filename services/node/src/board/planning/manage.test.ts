import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect } from "vitest";

import type { BoardCaller, BoardRequest } from "../contract/index.js";
import {
  AGENT,
  AT,
  claimResult,
  codeOf,
  DISABLED_AGENT,
  ELSEWHERE_AGENT,
  expectMethod,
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
  rowCount,
  showTask,
} from "../testing/task.js";
import {
  closeOpened,
  command,
  posted,
  replied,
  setup,
  showThread,
} from "../testing/thread.js";

afterEach(closeOpened);

type TaskRef = { readonly id: string; readonly revision: string };

const assign = (
  store: ReturnType<typeof setup>["store"],
  task: TaskRef,
  target: ({ readonly assignee: string } | { readonly pool: true }) & {
    readonly caller?: BoardCaller;
  },
) => {
  const { caller = OPERATOR, ...assignee } = target;
  return Effect.map(
    send(store, caller, {
      method: "board.task.assign",
      parameters: {
        ...assignee,
        commandId: command(),
        expectedRevision: task.revision,
        taskId: task.id,
      },
    }),
    (result) => expectMethod(result, "board.task.assign").task,
  );
};

const promote = (
  store: ReturnType<typeof setup>["store"],
  threadId: string,
  input: {
    readonly caller?: BoardCaller;
    readonly needs?: readonly string[];
    readonly workspaceId?: string;
  } = {},
) =>
  Effect.map(
    send(store, input.caller ?? OPERATOR, {
      method: "board.task.promote",
      parameters: {
        commandId: command(),
        ...(input.needs === undefined ? {} : { needs: input.needs }),
        threadId,
        workspaceId: input.workspaceId ?? WORKSPACE,
      },
    }),
    (result) => expectMethod(result, "board.task.promote").task,
  );

const replaceNeedsAs =
  (caller: BoardCaller) =>
  (
    store: ReturnType<typeof setup>["store"],
    task: TaskRef,
    needs: readonly string[],
  ) =>
    Effect.map(
      send(store, caller, {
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
const replaceNeeds = replaceNeedsAs(OPERATOR);

/** Every row a refused change must leave alone: tasks, needs, messages and receipts. */
const snapshot = (fixture: ReturnType<typeof setup>): string =>
  JSON.stringify(
    [
      "SELECT * FROM board_tasks ORDER BY thread_id",
      "SELECT * FROM board_task_needs ORDER BY task_id, position",
      "SELECT * FROM board_messages ORDER BY sequence",
      "SELECT count(*) AS n FROM command_receipts",
      "SELECT count(*) AS n FROM domain_events",
    ].map((sql) => fixture.database.prepare(sql).all()),
  );

const eventKinds = (fixture: ReturnType<typeof setup>, taskId: string) =>
  fixture.database
    .prepare(
      "SELECT event_type AS kind FROM domain_events WHERE aggregate_id = ? ORDER BY global_sequence",
    )
    .all(taskId)
    .map((row) => row.kind);

describe("board task assign", () => {
  it.effect(
    "keeps a task for one Agent's Sessions, and the pool returns it to any claimant",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const { database, store } = fixture;
        insertSession(database, "session_01");
        insertAgentSession(database, "session_02", AGENT);
        insertAgentSession(database, "session_03", OTHER_AGENT);
        const worker = sessionCaller("session_01");
        const created = yield* createTask(store);
        const assigned = yield* assign(store, created, { assignee: AGENT });
        expect(assigned).toMatchObject({
          assignee: AGENT,
          revision: "2",
          state: "ready",
        });
        const attempts = [
          claimTask(store, assigned),
          claimTask(store, assigned, { as: AGENT }),
          claimTask(store, assigned, { caller: worker }),
          claimTask(store, assigned, { as: AGENT, caller: worker }),
          claimTask(store, assigned, { caller: sessionCaller("session_03") }),
        ];
        expect(yield* Effect.forEach(attempts, codeOf)).toEqual(
          attempts.map(() => "board_task_assigned"),
        );
        const pooled = yield* assign(store, assigned, { pool: true });
        expect(pooled.assignee).toBeUndefined();
        expect(pooled.revision).toBe("3");
        const taken = yield* claimTask(store, pooled, { caller: worker });
        expect(taken.task.claim?.claimant).toMatchObject({
          sessionId: "session_01",
        });
        expect(eventKinds(fixture, created.id)).toEqual([
          "board.task.created",
          "board.task.assigned",
          "board.task.assigned",
          "board.task.claimed",
        ]);

        const second = yield* createTask(store);
        const kept = yield* assign(store, second, { assignee: AGENT });
        const claimed = yield* claimTask(store, kept, {
          caller: sessionCaller("session_02"),
        });
        expect(claimed.task).toMatchObject({
          assignee: AGENT,
          claim: { claimant: { sessionId: "session_02" } },
        });
      }),
  );

  it.effect(
    "refuses a Session, an Agent of no Project of the Workspace, a held or finished task and a stale revision, changing nothing",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const { database, store } = fixture;
        insertSession(database, "session_01");
        const ready = yield* createTask(store);
        const held = (yield* claimTask(store, yield* createTask(store))).task;
        const done = yield* finishTask(store, yield* createTask(store));
        const before = snapshot(fixture);
        const unknown = `agent_${"d".repeat(32)}`;
        const refusals = yield* Effect.forEach(
          [
            assign(store, ready, {
              assignee: AGENT,
              caller: sessionCaller("session_01"),
            }),
            assign(store, ready, { assignee: unknown }),
            assign(store, ready, { assignee: ELSEWHERE_AGENT }),
            assign(store, ready, { assignee: DISABLED_AGENT }),
            assign(store, held, { assignee: AGENT }),
            assign(store, done, { pool: true }),
            assign(store, { ...ready, revision: "2" }, { assignee: AGENT }),
          ],
          refusalOf,
        );
        expect(refusals).toEqual([
          {
            code: "role_denied",
            message: "A Session cannot assign a task; the board's owner does.",
          },
          {
            code: "resource_not_found",
            message: `The Agent ${unknown} is no Agent of this Workspace's Project.`,
          },
          {
            code: "resource_not_found",
            message: `The Agent ${ELSEWHERE_AGENT} is no Agent of this Workspace's Project.`,
          },
          {
            code: "resource_not_found",
            message: `The Agent ${DISABLED_AGENT} is disabled, so none of its Sessions can claim the task.`,
          },
          {
            code: "board_state_conflict",
            message:
              "The task is claimed; an assign needs ready or waiting or triage.",
          },
          {
            code: "board_state_conflict",
            message:
              "The task is completed; an assign needs ready or waiting or triage.",
          },
          {
            code: "board_revision_conflict",
            message:
              "The task revision is 1, not 2; read the task again before another change.",
          },
        ]);
        expect(snapshot(fixture)).toBe(before);
      }),
  );
  it.effect("assigns a task whose claim lapsed, which reads as ready", () =>
    Effect.gen(function* () {
      const { database, store } = setup();
      insertAgentSession(database, "session_02", AGENT);
      const task = yield* createTask(store);
      const claimed = claimResult(
        yield* send(store, OPERATOR, {
          method: "board.task.claim",
          parameters: {
            commandId: command(),
            expectedRevision: task.revision,
            leaseSeconds: 30,
            taskId: task.id,
          },
        }),
      ).task;
      yield* TestClock.adjust("1 minute");
      const assigned = yield* assign(store, claimed, { assignee: AGENT });
      expect(assigned).toMatchObject({
        assignee: AGENT,
        revision: "3",
        state: "ready",
      });
      expect(assigned.claim).toBeUndefined();
      const taken = yield* claimTask(store, assigned, {
        caller: sessionCaller("session_02"),
      });
      expect(taken.task.claim?.claimant).toMatchObject({
        sessionId: "session_02",
      });
    }),
  );
});

describe("board thread promote", () => {
  it.effect(
    "turns a posted thread into a task with the same id, root text, author and labels",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const { database, store } = fixture;
        const labels = [{ key: "area", value: "release" }];
        const thread = yield* posted(store, {
          as: "planner",
          labels,
          text: "Plan the release.\nThen ship it.",
        });
        const threadId = thread.thread.id;
        yield* replied(store, threadId);
        const open = yield* createTask(store);
        const root = () =>
          database
            .prepare("SELECT * FROM board_messages WHERE message_id = ?")
            .get(threadId);
        const before = root();
        const task = yield* promote(store, threadId, { needs: [open.id] });
        expect(task).toMatchObject({
          author: thread.message.author,
          id: threadId,
          labels,
          needs: [open.id],
          path: thread.thread.path,
          revision: "1",
          state: "waiting",
          text: thread.message.text,
        });
        expect(root()).toEqual(before);
        const shown = yield* showThread(store, threadId);
        expect(shown.thread).toMatchObject({ replyCount: 1, state: "waiting" });
        expect(shown.messages[0]).toEqual(thread.message);
        expect(eventKinds(fixture, threadId)).toEqual([
          "board.message.posted",
          "board.message.replied",
          "board.task.promoted",
        ]);

        const plain = yield* posted(store, { text: "Write the notes." });
        const readyTask = yield* promote(store, plain.thread.id);
        expect(readyTask).toMatchObject({
          author: OPERATOR.principal,
          state: "ready",
          text: "Write the notes.",
        });
      }),
  );

  it.effect(
    "refuses a task, a Run ledger thread, another Workspace's or an unknown thread, and a Session, changing nothing",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const { database, store } = fixture;
        insertSession(database, "session_01");
        database.exec(`
          INSERT INTO run_ledgers(run_id, workspace_id, task_count, created_at)
            VALUES ('run_01', '${WORKSPACE}', 1, '${AT}');
          INSERT INTO run_ledger_tasks(task_id, run_id, client_key, objective, revision, created_at, updated_at)
            VALUES ('task_ledger', 'run_01', 'a', 'Plan the work.', 1, '${AT}', '${AT}');`);
        yield* showTask(store, "task_ledger");
        const task = yield* createTask(store);
        const thread = yield* posted(store);
        const elsewhere = yield* posted(store, {
          workspaceId: OTHER_WORKSPACE,
        });
        const before = snapshot(fixture);
        const refusals = yield* Effect.forEach(
          [
            promote(store, task.id),
            promote(store, "task_ledger"),
            promote(store, elsewhere.thread.id),
            promote(store, "thread_unknown"),
            promote(store, thread.thread.id, {
              caller: sessionCaller("session_01"),
            }),
          ],
          refusalOf,
        );
        expect(refusals).toEqual([
          {
            code: "board_state_conflict",
            message:
              "The thread is a task already; change it with the board tasks commands.",
          },
          {
            code: "board_ledger_owned",
            message:
              "This thread is a Run ledger task; change it with the run.ledger commands.",
          },
          {
            code: "resource_not_found",
            message:
              "The board thread was not found on this Workspace's board.",
          },
          {
            code: "resource_not_found",
            message:
              "The board thread was not found on this Workspace's board.",
          },
          {
            code: "role_denied",
            message:
              "A Session cannot turn a thread into a task; the board's owner does.",
          },
        ]);
        expect(snapshot(fixture)).toBe(before);
      }),
  );

  it.effect(
    "starts a promoted thread ready when its need completed, and refuses an unknown, foreign or Run ledger need before any write",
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
        const done = yield* finishTask(store, yield* createTask(store));
        const elsewhere = yield* send(store, OPERATOR, {
          method: "board.task.create",
          parameters: {
            commandId: command(),
            path: "dev",
            text: "Elsewhere.",
            workspaceId: OTHER_WORKSPACE,
          },
        });
        const otherId =
          elsewhere.method === "board.task.create" ? elsewhere.task.id : "";
        const thread = yield* posted(store);
        const threadId = thread.thread.id;
        const before = snapshot(fixture);
        const refusals = yield* Effect.forEach(
          [["task_unknown"], [otherId], ["task_ledger"]],
          (needs) => refusalOf(promote(store, threadId, { needs })),
        );
        const missing = {
          code: "resource_not_found",
          message: "The board task was not found.",
        };
        expect(refusals).toEqual([
          missing,
          missing,
          {
            code: "board_ledger_owned",
            message:
              "The task task_ledger belongs to a Run ledger; a board task cannot wait on it.",
          },
        ]);
        expect(snapshot(fixture)).toBe(before);
        const task = yield* promote(store, threadId, { needs: [done.id] });
        expect(task).toMatchObject({
          id: threadId,
          needs: [done.id],
          revision: "1",
          state: "ready",
        });
      }),
  );
});

describe("board owner change replays", () => {
  it.effect(
    "answers a replayed command id of an assign, promote or needs replace as a duplicate, with no new revision, event or receipt",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const { store } = fixture;
        const task = yield* createTask(store);
        const open = yield* createTask(store);
        const thread = yield* posted(store);
        const twice = (request: BoardRequest) =>
          Effect.gen(function* () {
            const first = yield* send(store, OPERATOR, request);
            const after = snapshot(fixture);
            const again = yield* send(store, OPERATOR, request);
            expect(snapshot(fixture)).toBe(after);
            return [first, again].map((result) => ({
              delivery: "delivery" in result ? result.delivery : undefined,
              revision: "task" in result ? result.task?.revision : undefined,
            }));
          });
        const replays = yield* Effect.forEach(
          [
            {
              method: "board.task.assign",
              parameters: {
                assignee: AGENT,
                commandId: "command_assign",
                expectedRevision: "1",
                taskId: task.id,
              },
            },
            {
              method: "board.task.needs.replace",
              parameters: {
                commandId: "command_needs",
                expectedRevision: "2",
                needs: [open.id],
                taskId: task.id,
              },
            },
            {
              method: "board.task.promote",
              parameters: {
                commandId: "command_promote",
                threadId: thread.thread.id,
                workspaceId: WORKSPACE,
              },
            },
          ] as const,
          twice,
        );
        expect(replays).toEqual(
          ["2", "3", "1"].map((revision) => [
            { delivery: "new", revision },
            { delivery: "duplicate", revision },
          ]),
        );
      }),
  );
});

describe("board task needs replace", () => {
  it.effect("replaces what a task waits on and recomputes its state", () =>
    Effect.gen(function* () {
      const fixture = setup();
      const { database, store } = fixture;
      const open = yield* createTask(store);
      const done = yield* finishTask(store, yield* createTask(store));
      const task = yield* createTask(store, { needs: [open.id] });
      expect(task.state).toBe("waiting");
      const onDone = yield* replaceNeeds(store, task, [done.id]);
      expect(onDone).toMatchObject({
        needs: [done.id],
        revision: "2",
        state: "ready",
      });
      const onBoth = yield* replaceNeeds(store, onDone, [done.id, open.id]);
      expect(onBoth).toMatchObject({
        needs: [done.id, open.id],
        revision: "3",
        state: "waiting",
      });
      const onNone = yield* replaceNeeds(store, onBoth, []);
      expect(onNone.needs).toBeUndefined();
      expect(onNone).toMatchObject({ revision: "4", state: "ready" });
      expect(rowCount(database, "board_task_needs")).toBe(0);
      expect(eventKinds(fixture, task.id)).toEqual([
        "board.task.created",
        "board.task.needs.replaced",
        "board.task.needs.replaced",
        "board.task.needs.replaced",
      ]);
      const kept = yield* replaceNeeds(store, onNone, [open.id]);
      yield* finishTask(store, open);
      expect(yield* showTask(store, kept.id)).toMatchObject({
        revision: "6",
        state: "ready",
      });
    }),
  );

  it.effect(
    "refuses a cycle through needs across the board, and a self need, before any write",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const { store } = fixture;
        const first = yield* createTask(store, { path: "dev" });
        const second = yield* createTask(store, {
          needs: [first.id],
          path: "docs",
        });
        const third = yield* createTask(store, {
          needs: [second.id],
          path: "ops",
        });
        const other = yield* createTask(store);
        const before = snapshot(fixture);
        const refusals = yield* Effect.forEach(
          [
            replaceNeeds(store, first, [other.id, third.id]),
            replaceNeeds(store, first, [first.id]),
          ],
          refusalOf,
        );
        expect(refusals).toEqual([
          {
            code: "board_needs_invalid",
            message: `The board's task graph contains a cycle through \`${first.id}\`.`,
          },
          {
            code: "board_needs_invalid",
            message: `The board's task graph contains a self dependency: \`${first.id}\`.`,
          },
        ]);
        expect(snapshot(fixture)).toBe(before);
        const fine = yield* replaceNeeds(store, third, [first.id, other.id]);
        expect(fine.needs).toEqual([first.id, other.id]);
      }),
  );

  it.effect(
    "refuses a held or finished task, an unknown need, a stale revision and a Session, naming the reason",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const { database, store } = fixture;
        insertSession(database, "session_01");
        const ready = yield* createTask(store);
        const held = (yield* claimTask(store, yield* createTask(store))).task;
        const done = yield* finishTask(store, yield* createTask(store));
        const elsewhere = yield* send(store, OPERATOR, {
          method: "board.task.create",
          parameters: {
            commandId: command(),
            path: "dev",
            text: "Elsewhere.",
            workspaceId: OTHER_WORKSPACE,
          },
        });
        const otherId =
          elsewhere.method === "board.task.create" ? elsewhere.task.id : "";
        const before = snapshot(fixture);
        const refusals = yield* Effect.forEach(
          [
            replaceNeeds(store, held, [ready.id]),
            replaceNeeds(store, done, [ready.id]),
            replaceNeeds(store, ready, ["task_unknown"]),
            replaceNeeds(store, ready, [otherId]),
            replaceNeeds(store, { ...ready, revision: "3" }, []),
            replaceNeedsAs(sessionCaller("session_01"))(store, ready, []),
          ],
          refusalOf,
        );
        expect(refusals).toEqual([
          {
            code: "board_state_conflict",
            message:
              "The task is claimed; a needs change needs ready or waiting.",
          },
          {
            code: "board_state_conflict",
            message:
              "The task is completed; a needs change needs ready or waiting.",
          },
          {
            code: "resource_not_found",
            message: "The board task was not found.",
          },
          {
            code: "resource_not_found",
            message: "The board task was not found.",
          },
          {
            code: "board_revision_conflict",
            message:
              "The task revision is 1, not 3; read the task again before another change.",
          },
          {
            code: "role_denied",
            message:
              "A Session cannot replace a task's needs; the board's owner does.",
          },
        ]);
        expect(snapshot(fixture)).toBe(before);
      }),
  );

  it.effect("changes a task whose claim lapsed, which reads as ready", () =>
    Effect.gen(function* () {
      const { store } = setup();
      const open = yield* createTask(store);
      const task = yield* createTask(store);
      const claimed = claimResult(
        yield* send(store, OPERATOR, {
          method: "board.task.claim",
          parameters: {
            commandId: command(),
            expectedRevision: task.revision,
            leaseSeconds: 30,
            taskId: task.id,
          },
        }),
      ).task;
      yield* TestClock.adjust("1 minute");
      const changed = yield* replaceNeeds(store, claimed, [open.id]);
      expect(changed).toMatchObject({ revision: "3", state: "waiting" });
      expect(changed.claim).toBeUndefined();
    }),
  );
});
