import { it } from "@effect/vitest";
import { boardMessagePostResultSchema } from "@maiaos/protocol";
import { Effect, Fiber, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect } from "vitest";

import { makeBoardStore } from "../store/index.js";
import {
  codeOf,
  countingMint,
  expectMethod,
  insertSession,
  OPERATOR,
  OTHER_WORKSPACE,
  refusalOf,
  send,
  sessionCaller,
  WORKSPACE,
} from "../testing/store.js";
import {
  closeOpened,
  command,
  count,
  createTask,
  person,
  post,
  posted,
  replied,
  reply,
  setup,
  showThread,
} from "../testing/thread.js";

afterEach(closeOpened);

describe("posting a message", () => {
  it.effect(
    "starts a thread that is not a task and makes the Workspace's board",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        expect(count(fixture, "boards")).toBe(0);
        const result = yield* posted(fixture.store, {
          labels: [{ key: "area", value: "release" }],
          path: "dev/release",
        });
        expect(count(fixture, "boards")).toBe(1);
        expect(result).toMatchObject({
          delivery: "new",
          message: {
            author: person,
            labels: [{ key: "area", value: "release" }],
            text: "Plan the release.",
          },
          receipt: { target: { type: "board_thread" } },
          thread: { path: "dev/release" },
        });
        expect(result.message.id).toBe(result.thread.id);
        expect(result.receipt.target.id).toBe(result.thread.id);
        expect(result.thread.state).toBeUndefined();
        const board = fixture.database
          .prepare("SELECT count(*) AS total FROM board_tasks")
          .get();
        expect(board).toEqual({ total: 0 });
        const shown = yield* showThread(fixture.store, result.thread.id);
        expect(shown.thread.state).toBeUndefined();
        expect(shown.task).toBeUndefined();
        const tasks = expectMethod(
          yield* send(fixture.store, OPERATOR, {
            method: "board.task.list",
            parameters: { workspaceId: WORKSPACE },
          }),
          "board.task.list",
        );
        expect(tasks.items).toEqual([]);
        expect(
          yield* codeOf(
            send(fixture.store, OPERATOR, {
              method: "board.task.show",
              parameters: { taskId: result.thread.id },
            }),
          ),
        ).toBe("resource_not_found");
        expect(
          yield* codeOf(
            send(fixture.store, OPERATOR, {
              method: "board.task.claim",
              parameters: {
                commandId: command(),
                expectedRevision: "1",
                taskId: result.thread.id,
              },
            }),
          ),
        ).toBe("resource_not_found");
      }),
  );

  it.effect("reuses the board it made for the next post", () =>
    Effect.gen(function* () {
      const fixture = setup();
      yield* posted(fixture.store);
      yield* posted(fixture.store, { path: "ops" });
      expect(count(fixture, "boards")).toBe(1);
      expect(count(fixture, "board_threads")).toBe(2);
    }),
  );

  it.effect(
    "names an agent a principal acts as, and a Session from its credential",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        insertSession(fixture.database, "session_01");
        const named = yield* posted(fixture.store, { as: "planner" });
        expect(named.message.author).toEqual({
          agent: "planner",
          kind: "session",
          via: person,
        });
        const worker = yield* posted(fixture.store, {
          caller: sessionCaller("session_01"),
        });
        expect(worker.message.author).toEqual({
          agent: "worker",
          kind: "session",
          sessionId: "session_01",
          via: person,
        });
        const forged = {
          commandId: command(),
          path: "dev",
          sessionId: "session_99",
          text: "Another plan.",
          workspaceId: WORKSPACE,
        };
        const ignored = expectMethod(
          yield* send(fixture.store, sessionCaller("session_01"), {
            method: "board.message.post",
            parameters: forged,
          }),
          "board.message.post",
        );
        expect(ignored.message.author).toMatchObject({
          sessionId: "session_01",
        });
        expect(JSON.stringify(ignored)).not.toContain("session_99");
      }),
  );

  it.effect(
    "keeps a Session in its own Workspace and refuses an unknown one",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        insertSession(fixture.database, "session_01");
        expect(
          yield* codeOf(
            post(fixture.store, {
              caller: sessionCaller("session_01"),
              workspaceId: OTHER_WORKSPACE,
            }),
          ),
        ).toBe("role_denied");
        expect(
          yield* codeOf(post(fixture.store, { workspaceId: "workspace_99" })),
        ).toBe("resource_not_found");
        expect(count(fixture, "board_threads")).toBe(0);
      }),
  );

  it.effect("refuses a message over a limit and writes nothing", () =>
    Effect.gen(function* () {
      const fixture = setup();
      expect(
        yield* refusalOf(
          post(fixture.store, { text: "x".repeat(16 * 1024 + 1) }),
        ),
      ).toEqual({
        code: "board_limit_exceeded",
        message:
          "A board message passes its messageBytes limit of 16384 (got 16385).",
      });
      const labels = Array.from({ length: 65 }, (_, index) => ({
        key: `key${String(index)}`,
        value: "v",
      }));
      expect(yield* refusalOf(post(fixture.store, { labels }))).toEqual({
        code: "board_limit_exceeded",
        message: "A board message passes its labels limit of 64 (got 65).",
      });
      expect(count(fixture, "board_threads")).toBe(0);
      expect(count(fixture, "boards")).toBe(0);
      expect(count(fixture, "command_receipts")).toBe(0);
      yield* posted(fixture.store, { text: "x".repeat(16 * 1024) });
      expect(count(fixture, "board_threads")).toBe(1);
    }),
  );

  it.effect("replays a retried command and refuses a reused command id", () =>
    Effect.gen(function* () {
      const fixture = setup();
      const first = yield* posted(fixture.store, {
        commandId: "command_post_once",
      });
      const retry = yield* posted(fixture.store, {
        commandId: "command_post_once",
      });
      expect(retry).toMatchObject({
        delivery: "duplicate",
        message: { id: first.message.id },
        receipt: { receiptId: first.receipt.receiptId },
        thread: { id: first.thread.id },
      });
      expect(count(fixture, "board_threads")).toBe(1);
      expect(count(fixture, "command_receipts")).toBe(1);
      expect(
        yield* codeOf(
          post(fixture.store, {
            commandId: "command_post_once",
            text: "A different plan.",
          }),
        ),
      ).toBe("storage_conflict");
      expect(
        yield* codeOf(
          reply(fixture.store, first.thread.id, {
            commandId: "command_post_once",
          }),
        ),
      ).toBe("storage_conflict");
      expect(
        yield* codeOf(
          post(fixture.store, {
            caller: sessionCaller("session_01"),
            commandId: "command_post_once",
          }),
        ),
      ).toBe("storage_conflict");
      expect(count(fixture, "board_messages")).toBe(1);
    }),
  );

  it.effect(
    "keeps the receipt small for the largest message and replays it whole",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        const text = '"'.repeat(16 * 1024);
        const labels = Array.from({ length: 64 }, (_, index) => ({
          key: `key${String(index).padStart(2, "0")}${"k".repeat(59)}`,
          value: '"'.repeat(128),
        }));
        const first = yield* posted(fixture.store, {
          commandId: "command_largest",
          labels,
          text,
        });
        const stored = fixture.database
          .prepare(
            "SELECT length(result_json) AS size FROM command_receipts WHERE command_id = 'command_largest'",
          )
          .get() as { size: number };
        expect(stored.size).toBeLessThan(200);
        const retry = yield* posted(fixture.store, {
          commandId: "command_largest",
          labels,
          text,
        });
        expect(retry.delivery).toBe("duplicate");
        expect(retry.message).toEqual(first.message);
        expect(retry.message.text).toBe(text);
        expect(boardMessagePostResultSchema.safeParse(retry).success).toBe(
          true,
        );
        const answer = yield* replied(fixture.store, first.thread.id, {
          commandId: "command_largest_reply",
          labels,
          text,
        });
        const again = yield* replied(fixture.store, first.thread.id, {
          commandId: "command_largest_reply",
          labels,
          text,
        });
        expect(again).toMatchObject({
          delivery: "duplicate",
          message: answer.message,
        });
      }),
  );

  it.effect("records an event that names the thread and never the text", () =>
    Effect.gen(function* () {
      const fixture = setup();
      const first = yield* posted(fixture.store, { text: "A private plan." });
      yield* replied(fixture.store, first.thread.id, {
        text: "A private answer.",
      });
      const events = fixture.database
        .prepare(
          "SELECT event_type AS type, payload_json AS payload FROM domain_events WHERE event_type LIKE 'board.message.%' ORDER BY event_id",
        )
        .all() as { payload: string; type: string }[];
      expect(events.map(({ type }) => type)).toEqual([
        "board.message.posted",
        "board.message.replied",
      ]);
      events.forEach(({ payload }) => {
        expect(payload).toContain(first.thread.id);
        expect(payload).not.toContain("private");
      });
    }),
  );

  it.effect("samples the clock after it waits for the write lock", () =>
    Effect.gen(function* () {
      const fixture = setup();
      const semaphore = Semaphore.makeUnsafe(1);
      const store = makeBoardStore({
        database: fixture.database,
        mint: countingMint("lock"),
        readLedgerRun: () => new Map(),
        semaphore,
      });
      yield* semaphore.take(1);
      const waiting = yield* Effect.forkChild(posted(store));
      yield* TestClock.adjust("10 seconds");
      yield* semaphore.release(1);
      const result = yield* Fiber.join(waiting);
      expect(result.message.createdAt).toBe("1970-01-01T00:00:10.000Z");
    }),
  );
});

describe("replying to a thread", () => {
  it.effect("adds a message to a plain thread, in order, as its author", () =>
    Effect.gen(function* () {
      const fixture = setup();
      const root = yield* posted(fixture.store);
      const answer = yield* replied(fixture.store, root.thread.id, {
        as: "reviewer",
      });
      expect(answer).toMatchObject({
        delivery: "new",
        message: {
          author: { agent: "reviewer", kind: "session", via: person },
          text: "Ship on Friday.",
          threadId: root.thread.id,
        },
        receipt: { target: { id: root.thread.id, type: "board_thread" } },
      });
      expect(answer.message.id).not.toBe(root.thread.id);
      const shown = yield* showThread(fixture.store, root.thread.id);
      expect(shown.messages.map(({ id }) => id)).toEqual([
        root.message.id,
        answer.message.id,
      ]);
      expect(shown.thread.replyCount).toBe(1);
    }),
  );

  it.effect("joins a task's thread without moving the task", () =>
    Effect.gen(function* () {
      const fixture = setup();
      const task = yield* createTask(fixture.store);
      yield* replied(fixture.store, task.id, { text: "On it." });
      const shown = yield* showThread(fixture.store, task.id);
      expect(shown.messages.map(({ text }) => text)).toEqual([
        "Fix the login.",
        "On it.",
      ]);
      expect(shown.thread.state).toBe("ready");
      expect(shown.task).toMatchObject({
        id: task.id,
        ownedBy: "board",
        revision: "1",
        state: "ready",
      });
      const claimed = expectMethod(
        yield* send(fixture.store, OPERATOR, {
          method: "board.task.claim",
          parameters: {
            commandId: command(),
            expectedRevision: "1",
            taskId: task.id,
          },
        }),
        "board.task.claim",
      );
      expect(claimed.task.revision).toBe("2");
      const claimedShown = yield* showThread(fixture.store, task.id);
      expect(claimedShown.thread.state).toBe("claimed");
      expect(claimedShown.task?.claim?.claimant).toEqual(person);
      const taskShown = expectMethod(
        yield* send(fixture.store, OPERATOR, {
          method: "board.task.show",
          parameters: { taskId: task.id },
        }),
        "board.task.show",
      );
      expect(taskShown.messages).toHaveLength(2);
    }),
  );

  it.effect(
    "joins a Run ledger task's thread and leaves the ledger as it was",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        fixture.database.exec(`
        INSERT INTO run_ledgers(run_id, workspace_id, task_count, created_at)
          VALUES ('run_01', '${WORKSPACE}', 1, '2026-11-23T09:00:00.000Z');
        INSERT INTO run_ledger_tasks(task_id, run_id, client_key, objective, revision, created_at, updated_at)
          VALUES ('task_ledger', 'run_01', 'a', 'Plan the work.', 1, '2026-11-23T09:00:00.000Z', '2026-11-23T09:00:00.000Z');`);
        const before = fixture.database
          .prepare("SELECT revision, updated_at FROM run_ledger_tasks")
          .all();
        yield* replied(fixture.store, "task_ledger", { text: "Noted." });
        expect(
          fixture.database
            .prepare("SELECT revision, updated_at FROM run_ledger_tasks")
            .all(),
        ).toEqual(before);
        const shown = yield* showThread(fixture.store, "task_ledger");
        expect(shown.messages.map(({ text }) => text)).toEqual([
          "Plan the work.",
          "Noted.",
        ]);
        expect(shown.task).toMatchObject({
          ownedBy: "run-ledger",
          state: "ready",
        });
        expect(shown.thread).toMatchObject({ path: "runs", replyCount: 1 });
      }),
  );

  it.effect(
    "refuses an unknown thread, and another Workspace's thread for a Session",
    () =>
      Effect.gen(function* () {
        const fixture = setup();
        insertSession(fixture.database, "session_01");
        expect(yield* codeOf(reply(fixture.store, "thread_missing"))).toBe(
          "resource_not_found",
        );
        const other = yield* posted(fixture.store, {
          workspaceId: OTHER_WORKSPACE,
        });
        expect(
          yield* codeOf(
            reply(fixture.store, other.thread.id, {
              caller: sessionCaller("session_01"),
            }),
          ),
        ).toBe("resource_not_found");
        expect(count(fixture, "board_messages")).toBe(1);
        yield* replied(fixture.store, other.thread.id);
        expect(count(fixture, "board_messages")).toBe(2);
      }),
  );

  it.effect("refuses a reply over a limit and writes nothing", () =>
    Effect.gen(function* () {
      const fixture = setup();
      const root = yield* posted(fixture.store);
      expect(
        yield* refusalOf(
          reply(fixture.store, root.thread.id, {
            text: "x".repeat(16 * 1024 + 1),
          }),
        ),
      ).toEqual({
        code: "board_limit_exceeded",
        message:
          "A board message passes its messageBytes limit of 16384 (got 16385).",
      });
      expect(count(fixture, "board_messages")).toBe(1);
      expect(count(fixture, "command_receipts")).toBe(1);
    }),
  );

  it.effect("replays a retried reply and refuses a reused command id", () =>
    Effect.gen(function* () {
      const fixture = setup();
      const root = yield* posted(fixture.store);
      const first = yield* replied(fixture.store, root.thread.id, {
        commandId: "command_reply_once",
      });
      const retry = yield* replied(fixture.store, root.thread.id, {
        commandId: "command_reply_once",
      });
      expect(retry).toMatchObject({
        delivery: "duplicate",
        message: { id: first.message.id },
      });
      expect(count(fixture, "board_messages")).toBe(2);
      expect(
        yield* codeOf(
          reply(fixture.store, root.thread.id, {
            commandId: "command_reply_once",
            text: "Another answer.",
          }),
        ),
      ).toBe("storage_conflict");
      expect(count(fixture, "board_messages")).toBe(2);
    }),
  );
});
