import { it } from "@effect/vitest";
import { Effect } from "effect";
import { afterEach, describe, expect } from "vitest";

import {
  AT,
  codeOf,
  OPERATOR,
  OTHER_WORKSPACE,
  refusalOf,
  send,
} from "../testing/store.js";
import {
  changeTask,
  claimTask,
  createTask,
  finishTask,
  rowCount,
  showTask,
} from "../testing/task.js";
import { closeOpened, command, setup } from "../testing/thread.js";

afterEach(closeOpened);

/** Every event the command that caused the task's last event caused, in order. */
const eventsWithLastOf = (
  fixture: ReturnType<typeof setup>,
  taskId: string,
): readonly unknown[] =>
  fixture.database
    .prepare(
      `SELECT event_type AS kind, aggregate_id AS id, aggregate_sequence AS seq FROM domain_events
       WHERE command_id = (SELECT command_id FROM domain_events
         WHERE aggregate_id = ? ORDER BY global_sequence DESC LIMIT 1)
       ORDER BY global_sequence`,
    )
    .all(taskId)
    .map((row) => ({ ...row }));

describe("board task needs", () => {
  it.effect(
    "waits until every task it needs completed, across paths, and readies in the completing settle",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const { store } = fixture;
        const build = yield* createTask(store, { path: "dev/build" });
        const guide = yield* createTask(store, { path: "docs" });
        const release = yield* createTask(store, {
          needs: [build.id, guide.id],
          path: "ops/release",
        });
        expect(release).toMatchObject({
          needs: [build.id, guide.id],
          revision: "1",
          state: "waiting",
        });
        expect(yield* codeOf(claimTask(store, release))).toBe(
          "board_state_conflict",
        );
        yield* finishTask(store, build);
        expect(yield* showTask(store, release.id)).toMatchObject({
          revision: "1",
          state: "waiting",
        });
        const done = yield* finishTask(store, guide);
        expect(done.state).toBe("completed");
        const ready = yield* showTask(store, release.id);
        expect(ready).toMatchObject({ revision: "2", state: "ready" });
        expect(ready.updatedAt).toBe(done.updatedAt);
        expect(eventsWithLastOf(fixture, release.id)).toEqual([
          { id: guide.id, kind: "board.task.completed", seq: 3 },
          { id: release.id, kind: "board.task.readied", seq: 2 },
        ]);
        const claimed = yield* claimTask(store, ready);
        expect(claimed.receipt.aggregateRevision).toBe("3");
      }),
  );

  it.effect("readies nothing when a task it needs fails or is cancelled", () =>
    Effect.gen(function* () {
      const { store } = setup();
      const failing = yield* createTask(store);
      const cancelled = yield* createTask(store);
      const afterFail = yield* createTask(store, { needs: [failing.id] });
      const afterCancel = yield* createTask(store, { needs: [cancelled.id] });
      expect((yield* finishTask(store, failing, "board.task.fail")).state).toBe(
        "failed",
      );
      yield* changeTask(store, cancelled, "board.task.cancel");
      expect((yield* showTask(store, afterFail.id)).state).toBe("waiting");
      expect((yield* showTask(store, afterCancel.id)).state).toBe("waiting");
    }),
  );

  it.effect(
    "starts ready when every task it needs completed, and a reopen of a prerequisite leaves its dependents as they are",
    () =>
      Effect.gen(function* () {
        const { store } = setup();
        const first = yield* createTask(store);
        const completed = yield* finishTask(store, first);
        const after = yield* createTask(store, { needs: [first.id] });
        expect(after.state).toBe("ready");
        const reopened = yield* changeTask(
          store,
          completed,
          "board.task.reopen",
        );
        expect(reopened.state).toBe("ready");
        expect(yield* showTask(store, after.id)).toMatchObject({
          revision: "1",
          state: "ready",
        });
      }),
  );

  it.effect(
    "readies only a waiting dependent: a cancelled or claimed one stays as it is when its need completes, again after a reopen",
    () =>
      Effect.gen(function* () {
        const { store } = setup();
        const need = yield* createTask(store);
        const cancelled = yield* changeTask(
          store,
          yield* createTask(store, { needs: [need.id] }),
          "board.task.cancel",
        );
        const claimable = yield* createTask(store, { needs: [need.id] });
        const completed = yield* finishTask(store, need);
        expect(yield* showTask(store, cancelled.id)).toMatchObject({
          revision: cancelled.revision,
          state: "cancelled",
        });
        const claimed = (yield* claimTask(
          store,
          yield* showTask(store, claimable.id),
        )).task;
        const reopened = yield* changeTask(
          store,
          completed,
          "board.task.reopen",
        );
        yield* finishTask(store, reopened);
        expect(yield* showTask(store, cancelled.id)).toMatchObject({
          revision: cancelled.revision,
          state: "cancelled",
        });
        expect(yield* showTask(store, claimed.id)).toMatchObject({
          revision: claimed.revision,
          state: "claimed",
        });
      }),
  );

  it.effect("starts waiting when one need completed and another has not", () =>
    Effect.gen(function* () {
      const { store } = setup();
      const open = yield* createTask(store);
      const done = yield* createTask(store);
      yield* finishTask(store, done);
      const both = yield* createTask(store, { needs: [done.id, open.id] });
      expect(both.state).toBe("waiting");
    }),
  );

  it.effect(
    "reopens a finished task as waiting while a task it needs has not completed",
    () =>
      Effect.gen(function* () {
        const { store } = setup();
        const prerequisite = yield* createTask(store);
        const dependent = yield* createTask(store, {
          needs: [prerequisite.id],
        });
        const cancelled = yield* changeTask(
          store,
          dependent,
          "board.task.cancel",
        );
        expect(
          (yield* changeTask(store, cancelled, "board.task.reopen")).state,
        ).toBe("waiting");
        yield* finishTask(store, prerequisite);
        expect((yield* showTask(store, dependent.id)).state).toBe("ready");
      }),
  );

  it.effect(
    "refuses a need that is unknown, of another Workspace, a plain thread or a Run ledger task, and writes nothing",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const { database, store } = fixture;
        database.exec(`
          INSERT INTO run_ledgers(run_id, workspace_id, task_count, created_at)
            VALUES ('run_01', 'workspace_01', 1, '${AT}');
          INSERT INTO run_ledger_tasks(task_id, run_id, client_key, objective, revision, created_at, updated_at)
            VALUES ('task_ledger', 'run_01', 'a', 'Plan the work.', 1, '${AT}', '${AT}');`);
        yield* showTask(store, "task_ledger");
        const elsewhere = yield* send(store, OPERATOR, {
          method: "board.task.create",
          parameters: {
            commandId: command(),
            path: "dev",
            text: "Elsewhere.",
            workspaceId: OTHER_WORKSPACE,
          },
        });
        const thread = yield* send(store, OPERATOR, {
          method: "board.message.post",
          parameters: {
            commandId: command(),
            path: "dev",
            text: "A thread.",
            workspaceId: "workspace_01",
          },
        });
        const threads = rowCount(database, "board_threads");
        const elsewhereId =
          elsewhere.method === "board.task.create" ? elsewhere.task.id : "";
        const threadId =
          thread.method === "board.message.post" ? thread.thread.id : "";
        const codes = yield* Effect.forEach(
          ["task_missing", elsewhereId, threadId],
          (need) => codeOf(createTask(store, { needs: [need] })),
        );
        expect(codes).toEqual([
          "resource_not_found",
          "resource_not_found",
          "resource_not_found",
        ]);
        expect(
          yield* refusalOf(createTask(store, { needs: ["task_ledger"] })),
        ).toEqual({
          code: "board_ledger_owned",
          message:
            "The task task_ledger belongs to a Run ledger; a board task cannot wait on it.",
        });
        expect(rowCount(database, "board_threads")).toBe(threads);
        expect(rowCount(database, "board_task_needs")).toBe(0);
      }),
  );
});
