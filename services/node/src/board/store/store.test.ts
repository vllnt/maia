import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import {
  type BoardTaskAssignParameters,
  type BoardTaskCreateParameters,
  type BoardTaskNeedsReplaceParameters,
  type BoardTaskUpdateParameters,
  MAIA_PROTOCOL_VERSION,
  MAX_BOARD_TASK_NEEDS,
} from "@maiaos/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { afterEach, describe, expect } from "vitest";

import { kernelCall, type KernelOperation } from "../../kernel/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  admitRequest,
  statusCode,
} from "../../runtime/node-api/request/index.js";
import { onBeforeCommit } from "../../storage/transaction/index.js";
import type { BoardCaller, BoardResult } from "../contract/index.js";
import {
  boardDatabase,
  boardStore,
  codeOf,
  expectMethod,
  OPERATOR,
  OTHER_WORKSPACE,
  refusalOf,
  send,
  sessionCaller,
  WORKSPACE,
} from "../testing/store.js";
import {
  changeTask,
  claimTask,
  createTask,
  finishTask,
} from "../testing/task.js";
import { command } from "../testing/thread.js";

import type {
  BoardAssignOperation,
  BoardCancelOperation,
  BoardCreateOperation,
  BoardNeedsReplaceOperation,
  BoardReopenOperation,
  BoardStore,
  BoardUpdateOperation,
} from "./store.js";

/**
 * `board.task.cancel` through the kernel: the lookup, the change and
 * its activity, event, the revision it advances and its receipt share one immediate
 * transaction under the Node's writer lock, after authentication, strict
 * decoding and authorization.
 */

const opened: (() => void)[] = [];
afterEach(() => {
  opened.splice(0).forEach((close) => {
    close();
  });
});

const setup = () => {
  const fixture = boardDatabase();
  opened.push(fixture.close);
  return { ...fixture, store: boardStore(fixture.database, "k") };
};

type Parameters = {
  readonly as?: string;
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly taskId: string;
};

/** A board operation of the kernel with a count of the transactions it opened. */
const counted = <TInput>(
  source: KernelOperation<BoardCaller, TInput, BoardResult>,
) => {
  let transactions = 0;
  const operation: KernelOperation<BoardCaller, TInput, BoardResult> = {
    ...source,
    transact: (caller, body) =>
      Effect.suspend(() => {
        transactions += 1;
        return source.transact(caller, body);
      }),
  };
  return { operation, transactions: () => transactions };
};

const cancel = (
  operation: BoardCancelOperation,
  input: unknown,
  caller: BoardCaller = OPERATOR,
) =>
  Effect.map(
    kernelCall(operation, { authenticate: Effect.succeed(caller), input }),
    (result) => expectMethod(result, "board.task.cancel"),
  );

const count = (database: DatabaseSync, table: string): number =>
  Number(database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n ?? -1);

/** Every row a cancel writes, and the task's own state. */
const snapshot = (database: DatabaseSync, taskId: string) => ({
  activity: count(database, "board_task_activity"),
  aggregate: database
    .prepare(
      "SELECT revision FROM aggregate_revisions WHERE aggregate_id = ? ORDER BY 1",
    )
    .all(taskId),
  events: count(database, "domain_events"),
  receipts: count(database, "command_receipts"),
  task: database
    .prepare(
      "SELECT state, revision, claimant FROM board_tasks WHERE thread_id = ?",
    )
    .get(taskId),
});

const openTask = (store: BoardStore) =>
  Effect.map(createTask(store), (task): Parameters => ({
    commandId: command(),
    expectedRevision: task.revision,
    taskId: task.id,
  }));

describe("board.task.cancel through the kernel", () => {
  it.effect(
    "replays a lost reply's receipt and refuses the command id for other input",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = yield* openTask(store);
        const other = yield* createTask(store);
        const first = yield* cancel(store.cancel, parameters);
        expect(first.delivery).toBe("new");
        expect(first.task).toMatchObject({ revision: "2", state: "cancelled" });
        const after = snapshot(database, parameters.taskId);
        const retry = yield* cancel(store.cancel, parameters);
        expect(retry.delivery).toBe("duplicate");
        expect(retry.receipt).toEqual(first.receipt);
        expect(retry.task.revision).toBe("2");
        expect(snapshot(database, parameters.taskId)).toEqual(after);
        const reused = yield* Effect.forEach(
          [
            { ...parameters, as: "reviewer" },
            { ...parameters, taskId: other.id },
            { ...parameters, expectedRevision: "2" },
          ],
          (changed) => codeOf(cancel(store.cancel, changed)),
        );
        expect(reused).toEqual(
          Array.from({ length: 3 }, () => "storage_conflict"),
        );
        expect(statusCode("storage_conflict")).toBe(409);
        const otherActor = yield* codeOf(
          cancel(store.cancel, parameters, {
            actorId: "actor_person_02",
            principal: { id: "actor_person_02", kind: "person" },
          }),
        );
        expect(otherActor).toBe("storage_conflict");
        expect(snapshot(database, parameters.taskId)).toEqual(after);
      }),
  );

  it.effect(
    "commits ten synchronized duplicates once and answers nine with the same receipt",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = yield* openTask(store);
        const before = snapshot(database, parameters.taskId);
        const latch = yield* Deferred.make<true>();
        const racing: BoardCancelOperation = {
          ...store.cancel,
          authorize: (caller, input) =>
            Deferred.await(latch).pipe(
              Effect.andThen(Effect.yieldNow),
              Effect.andThen(store.cancel.authorize(caller, input)),
            ),
        };
        const fibers = yield* Effect.forEach(Array.from({ length: 10 }), () =>
          Effect.forkChild(cancel(racing, parameters)),
        );
        yield* Deferred.succeed(latch, true);
        const answers = yield* Fiber.joinAll(fibers);
        expect(
          answers.filter((answer) => answer.delivery === "new"),
        ).toHaveLength(1);
        expect(
          new Set(answers.map((answer) => answer.receipt.receiptId)).size,
        ).toBe(1);
        expect(
          new Set(answers.map((answer) => answer.receipt.eventCursor)).size,
        ).toBe(1);
        const after = snapshot(database, parameters.taskId);
        expect(after.task).toMatchObject({ revision: 2, state: "cancelled" });
        expect([after.activity, after.events, after.receipts]).toEqual([
          before.activity + 1,
          before.events + 1,
          before.receipts + 1,
        ]);
      }),
  );

  it.effect(
    "refuses an excess field before any transaction, even for a command id already used",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = yield* openTask(store);
        yield* cancel(store.cancel, parameters);
        const after = snapshot(database, parameters.taskId);
        const { operation, transactions } = counted(store.cancel);
        const code = yield* codeOf(
          cancel(operation, { ...parameters, extra: 1 }),
        );
        expect(code).toBe("frame_invalid");
        expect(statusCode("frame_invalid")).toBe(400);
        expect(transactions()).toBe(0);
        const admitted = yield* codeOf(
          admitRequest(
            {
              kind: "request",
              messageId: "request_cancel",
              payload: {
                method: "board.task.cancel",
                parameters: { ...parameters, extra: 1 },
              },
              protocolVersion: MAIA_PROTOCOL_VERSION,
            },
            [MAIA_PROTOCOL_VERSION],
          ),
        );
        expect(admitted).toBe("frame_invalid");
        expect(snapshot(database, parameters.taskId)).toEqual(after);
      }),
  );

  it.effect("refuses a stale revision with 409 and writes nothing", () =>
    Effect.gen(function* () {
      const { database, store } = setup();
      const parameters = yield* openTask(store);
      yield* claimTask(store, {
        id: parameters.taskId,
        revision: parameters.expectedRevision,
      });
      const before = snapshot(database, parameters.taskId);
      const code = yield* codeOf(cancel(store.cancel, parameters));
      expect(code).toBe("board_revision_conflict");
      expect(statusCode("board_revision_conflict")).toBe(409);
      expect(snapshot(database, parameters.taskId)).toEqual(before);
    }),
  );

  it.effect(
    "rolls back a fault during the write and one before commit, then a retry of the same command commits",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = yield* openTask(store);
        const before = snapshot(database, parameters.taskId);
        database.exec(
          `CREATE TEMP TRIGGER kernel_fault BEFORE INSERT ON domain_events
           BEGIN SELECT RAISE(ABORT, 'injected fault'); END`,
        );
        expect(yield* codeOf(cancel(store.cancel, parameters))).toBe(
          "storage_failed",
        );
        expect(database.isTransaction).toBe(false);
        expect(snapshot(database, parameters.taskId)).toEqual(before);
        database.exec("DROP TRIGGER kernel_fault");

        let armed = true;
        const seen: number[] = [];
        onBeforeCommit(database, (connection) => {
          if (!armed) return;
          seen.push(
            Number(
              connection
                .prepare(
                  "SELECT COUNT(*) AS n FROM command_receipts WHERE command_id = ?",
                )
                .get(parameters.commandId)?.n,
            ),
          );
          throw new Error("injected before-commit fault");
        });
        expect(yield* codeOf(cancel(store.cancel, parameters))).toBe(
          "storage_failed",
        );
        expect(seen).toEqual([1]);
        expect(database.isTransaction).toBe(false);
        expect(snapshot(database, parameters.taskId)).toEqual(before);
        armed = false;

        const retried = yield* cancel(store.cancel, parameters);
        expect(retried.delivery).toBe("new");
        expect(retried.task).toMatchObject({
          revision: "2",
          state: "cancelled",
        });
      }),
  );

  it.effect(
    "refuses a Session and an unconfirmed consequential operation before any transaction",
    () =>
      Effect.gen(function* () {
        const { store } = setup();
        const parameters = yield* openTask(store);
        yield* cancel(store.cancel, parameters);
        const { operation, transactions } = counted(store.cancel);
        const denied = yield* codeOf(
          cancel(operation, parameters, sessionCaller("session_01")),
        );
        expect(denied).toBe("role_denied");
        expect(statusCode("role_denied")).toBe(403);
        const unconfirmed = yield* codeOf(
          cancel(
            { ...operation, method: "board.task.delegate.confirm" },
            parameters,
          ),
        );
        expect(unconfirmed).toBe("role_denied");
        const failedAuthentication = yield* codeOf(
          kernelCall(operation, {
            authenticate: Effect.fail(
              makeNodeRuntimeError("authentication_failed", "No operator."),
            ),
            input: { ...parameters, extra: 1 },
          }),
        );
        expect(failedAuthentication).toBe("authentication_failed");
        expect(transactions()).toBe(0);
      }),
  );
});

/** An owner's assign on the store's change path, which runs it through the kernel. */
const assign = (
  store: BoardStore,
  parameters: BoardTaskAssignParameters,
  caller: BoardCaller = OPERATOR,
) =>
  Effect.map(
    send(store, caller, { method: "board.task.assign", parameters }),
    (result) => expectMethod(result, "board.task.assign"),
  );

const PERSON = { personAssignee: "person_01" } as const;

describe("board.task.assign through the kernel", () => {
  it.effect(
    "refuses a Session before any transaction, even for a command id already used",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = { ...(yield* openTask(store)), ...PERSON };
        const first = yield* assign(store, parameters);
        expect(first.task).toMatchObject({
          personAssignee: "person_01",
          revision: "2",
        });
        const after = snapshot(database, parameters.taskId);
        const denied = yield* refusalOf(
          assign(store, parameters, sessionCaller("session_01")),
        );
        expect(denied).toEqual({
          code: "role_denied",
          message: "A Session cannot assign a task; the board's owner does.",
        });
        const { operation, transactions } = counted(store.assign);
        expect(
          yield* codeOf(
            kernelCall(operation, {
              authenticate: Effect.succeed(sessionCaller("session_01")),
              input: parameters,
            }),
          ),
        ).toBe("role_denied");
        expect(transactions()).toBe(0);
        expect(snapshot(database, parameters.taskId)).toEqual(after);
      }),
  );

  it.effect(
    "decodes strictly before the lookup: an excess field or not exactly one target writes nothing",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = { ...(yield* openTask(store)), pool: true as const };
        yield* assign(store, parameters);
        const after = snapshot(database, parameters.taskId);
        const excess = { ...parameters, extra: 1 };
        const none = {
          commandId: command(),
          expectedRevision: "2",
          taskId: parameters.taskId,
        };
        const invalid: readonly BoardTaskAssignParameters[] = [
          excess,
          { ...none, ...PERSON, pool: true },
          none,
        ];
        const codes = yield* Effect.forEach(invalid, (input) =>
          codeOf(assign(store, input)),
        );
        expect(codes).toEqual(invalid.map(() => "frame_invalid"));
        const { operation, transactions } = counted(store.assign);
        yield* Effect.forEach(invalid, (input) =>
          codeOf(
            kernelCall(operation, {
              authenticate: Effect.succeed(OPERATOR),
              input,
            }),
          ),
        );
        expect(transactions()).toBe(0);
        expect(snapshot(database, parameters.taskId)).toEqual(after);
      }),
  );

  it.effect(
    "replays a lost reply, refuses the command id for another target or actor, and refuses a stale revision with 409",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = { ...(yield* openTask(store)), ...PERSON };
        const first = yield* assign(store, parameters);
        expect(first.delivery).toBe("new");
        const after = snapshot(database, parameters.taskId);
        const retry = yield* assign(store, parameters);
        expect(retry.delivery).toBe("duplicate");
        expect(retry.receipt).toEqual(first.receipt);
        const conflicts = yield* Effect.forEach(
          [
            assign(store, { ...parameters, personAssignee: "person_02" }),
            assign(store, parameters, {
              actorId: "actor_person_02",
              principal: { id: "actor_person_02", kind: "person" },
            }),
          ],
          codeOf,
        );
        expect(conflicts).toEqual(["storage_conflict", "storage_conflict"]);
        const stale = yield* codeOf(
          assign(store, { ...parameters, commandId: command() }),
        );
        expect(stale).toBe("board_revision_conflict");
        expect(statusCode("board_revision_conflict")).toBe(409);
        expect(snapshot(database, parameters.taskId)).toEqual(after);
      }),
  );

  it.effect(
    "commits ten synchronized duplicates once, and rolls back a fault so a retry commits",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = { ...(yield* openTask(store)), pool: true as const };
        const before = snapshot(database, parameters.taskId);
        database.exec(
          `CREATE TEMP TRIGGER kernel_fault BEFORE INSERT ON domain_events
           BEGIN SELECT RAISE(ABORT, 'injected fault'); END`,
        );
        expect(yield* codeOf(assign(store, parameters))).toBe("storage_failed");
        expect(database.isTransaction).toBe(false);
        expect(snapshot(database, parameters.taskId)).toEqual(before);
        database.exec("DROP TRIGGER kernel_fault");

        const latch = yield* Deferred.make<true>();
        const racing: BoardAssignOperation = {
          ...store.assign,
          authorize: (caller, input) =>
            Deferred.await(latch).pipe(
              Effect.andThen(Effect.yieldNow),
              Effect.andThen(store.assign.authorize(caller, input)),
            ),
        };
        const fibers = yield* Effect.forEach(Array.from({ length: 10 }), () =>
          Effect.forkChild(
            kernelCall(racing, {
              authenticate: Effect.succeed(OPERATOR),
              input: parameters,
            }).pipe(
              Effect.map((result) => expectMethod(result, "board.task.assign")),
            ),
          ),
        );
        yield* Deferred.succeed(latch, true);
        const answers = yield* Fiber.joinAll(fibers);
        expect(answers.map((answer) => answer.delivery).sort()).toEqual([
          ...Array.from({ length: 9 }, () => "duplicate"),
          "new",
        ]);
        expect(
          new Set(answers.map((answer) => answer.receipt.receiptId)).size,
        ).toBe(1);
        const after = snapshot(database, parameters.taskId);
        expect(after.task).toMatchObject({ revision: 2, state: "ready" });
        expect([after.activity, after.events, after.receipts]).toEqual([
          before.activity + 1,
          before.events + 1,
          before.receipts + 1,
        ]);
      }),
  );
});

/** A reopen on the store's change path, which runs it through the kernel. */
const reopen = (
  store: BoardStore,
  parameters: Parameters,
  caller: BoardCaller = OPERATOR,
) =>
  Effect.map(
    send(store, caller, { method: "board.task.reopen", parameters }),
    (result) => expectMethod(result, "board.task.reopen"),
  );

/** A cancelled task and the parameters of its reopen. */
const cancelledTask = (store: BoardStore, needs: readonly string[] = []) =>
  Effect.gen(function* () {
    const task = yield* createTask(store, { needs });
    const cancelled = yield* changeTask(store, task, "board.task.cancel");
    return {
      commandId: command(),
      expectedRevision: cancelled.revision,
      taskId: task.id,
    } satisfies Parameters;
  });

const outcomeOf = (database: DatabaseSync, taskId: string) =>
  database
    .prepare("SELECT outcome FROM board_tasks WHERE thread_id = ?")
    .get(taskId)?.outcome;

describe("board.task.reopen through the kernel", () => {
  it.effect(
    "refuses a Session before any transaction, even for a command id already used",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = yield* cancelledTask(store);
        expect((yield* reopen(store, parameters)).delivery).toBe("new");
        const after = snapshot(database, parameters.taskId);
        const denied = yield* refusalOf(
          reopen(store, parameters, sessionCaller("session_01")),
        );
        expect(denied).toEqual({
          code: "role_denied",
          message: "A Session never reopens a task; a person does.",
        });
        expect(statusCode("role_denied")).toBe(403);
        const { operation, transactions } = counted(store.reopen);
        expect(
          yield* codeOf(
            kernelCall(operation, {
              authenticate: Effect.succeed(sessionCaller("session_01")),
              input: parameters,
            }),
          ),
        ).toBe("role_denied");
        expect(transactions()).toBe(0);
        expect(snapshot(database, parameters.taskId)).toEqual(after);
      }),
  );

  it.effect(
    "refuses an excess field before any transaction, even for a command id already used",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = yield* cancelledTask(store);
        yield* reopen(store, parameters);
        const after = snapshot(database, parameters.taskId);
        const excess = { ...parameters, extra: 1 };
        expect(yield* codeOf(reopen(store, excess))).toBe("frame_invalid");
        const { operation, transactions } = counted(store.reopen);
        expect(
          yield* codeOf(
            kernelCall(operation, {
              authenticate: Effect.succeed(OPERATOR),
              input: excess,
            }),
          ),
        ).toBe("frame_invalid");
        expect(transactions()).toBe(0);
        expect(snapshot(database, parameters.taskId)).toEqual(after);
      }),
  );

  it.effect(
    "readies by needs and clears the claim and reason, replays a lost reply, refuses the command id for other input or actor and a stale revision with 409",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const prerequisite = yield* createTask(store);
        const parameters = yield* cancelledTask(store, [prerequisite.id]);
        const before = snapshot(database, parameters.taskId);
        const first = yield* reopen(store, parameters);
        expect(first.delivery).toBe("new");
        expect(first.task).toMatchObject({ revision: "3", state: "waiting" });
        const after = snapshot(database, parameters.taskId);
        expect(after.task).toMatchObject({ revision: 3, state: "waiting" });
        expect(after.task?.claimant).toBeNull();
        expect([after.activity, after.events, after.receipts]).toEqual([
          before.activity + 1,
          before.events + 1,
          before.receipts + 1,
        ]);
        const retry = yield* reopen(store, parameters);
        expect(retry.delivery).toBe("duplicate");
        expect(retry.receipt).toEqual(first.receipt);
        const conflicts = yield* Effect.forEach(
          [
            reopen(store, { ...parameters, as: "reviewer" }),
            reopen(store, { ...parameters, taskId: prerequisite.id }),
            reopen(store, parameters, {
              actorId: "actor_person_02",
              principal: { id: "actor_person_02", kind: "person" },
            }),
          ],
          codeOf,
        );
        expect(conflicts).toEqual(
          Array.from({ length: 3 }, () => "storage_conflict"),
        );
        const stale = yield* codeOf(
          reopen(store, { ...parameters, commandId: command() }),
        );
        expect(stale).toBe("board_revision_conflict");
        expect(statusCode("board_revision_conflict")).toBe(409);
        expect(snapshot(database, parameters.taskId)).toEqual(after);

        const failed = yield* finishTask(
          store,
          yield* createTask(store),
          "board.task.fail",
        );
        expect(outcomeOf(database, failed.id)).toBe("It broke.");
        const reopened = yield* reopen(store, {
          commandId: command(),
          expectedRevision: failed.revision,
          taskId: failed.id,
        });
        expect(reopened.task.state).toBe("ready");
        expect(reopened.task.reason).toBeUndefined();
        expect(outcomeOf(database, failed.id)).toBeNull();
        const settled = snapshot(database, failed.id).task;
        expect(settled).toMatchObject({ state: "ready" });
        expect(settled?.claimant).toBeNull();
      }),
  );

  it.effect(
    "commits ten synchronized duplicates once, and rolls back faults during the write and before commit so a retry commits",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = yield* cancelledTask(store);
        const before = snapshot(database, parameters.taskId);
        database.exec(
          `CREATE TEMP TRIGGER kernel_fault BEFORE INSERT ON domain_events
           BEGIN SELECT RAISE(ABORT, 'injected fault'); END`,
        );
        expect(yield* codeOf(reopen(store, parameters))).toBe("storage_failed");
        expect(database.isTransaction).toBe(false);
        expect(snapshot(database, parameters.taskId)).toEqual(before);
        database.exec("DROP TRIGGER kernel_fault");
        let armed = true;
        onBeforeCommit(database, () => {
          if (armed) throw new Error("injected before-commit fault");
        });
        expect(yield* codeOf(reopen(store, parameters))).toBe("storage_failed");
        expect(database.isTransaction).toBe(false);
        expect(snapshot(database, parameters.taskId)).toEqual(before);
        armed = false;

        const latch = yield* Deferred.make<true>();
        const racing: BoardReopenOperation = {
          ...store.reopen,
          authorize: (caller, input) =>
            Deferred.await(latch).pipe(
              Effect.andThen(Effect.yieldNow),
              Effect.andThen(store.reopen.authorize(caller, input)),
            ),
        };
        const fibers = yield* Effect.forEach(Array.from({ length: 10 }), () =>
          Effect.forkChild(
            kernelCall(racing, {
              authenticate: Effect.succeed(OPERATOR),
              input: parameters,
            }).pipe(
              Effect.map((result) => expectMethod(result, "board.task.reopen")),
            ),
          ),
        );
        yield* Deferred.succeed(latch, true);
        const answers = yield* Fiber.joinAll(fibers);
        expect(answers.map((answer) => answer.delivery).sort()).toEqual([
          ...Array.from({ length: 9 }, () => "duplicate"),
          "new",
        ]);
        expect(
          new Set(answers.map((answer) => answer.receipt.receiptId)).size,
        ).toBe(1);
        const after = snapshot(database, parameters.taskId);
        expect(after.task).toMatchObject({ revision: 3, state: "ready" });
        expect([after.activity, after.events, after.receipts]).toEqual([
          before.activity + 1,
          before.events + 1,
          before.receipts + 1,
        ]);
      }),
  );
});

/** A create on the store's change path, which runs it through the kernel. */
const create = (
  store: BoardStore,
  parameters: BoardTaskCreateParameters,
  caller: BoardCaller = OPERATOR,
) =>
  Effect.map(
    send(store, caller, { method: "board.task.create", parameters }),
    (result) => expectMethod(result, "board.task.create"),
  );

/** A create through the kernel with the operation itself, as a racing or counted test runs it. */
const createThrough = (
  operation: BoardCreateOperation,
  input: unknown,
  caller: BoardCaller = OPERATOR,
) =>
  Effect.map(
    kernelCall(operation, { authenticate: Effect.succeed(caller), input }),
    (result) => expectMethod(result, "board.task.create"),
  );

const creation = (
  extra: Partial<BoardTaskCreateParameters> = {},
): BoardTaskCreateParameters => ({
  commandId: command(),
  path: "dev",
  text: "Ship the release notes.",
  workspaceId: WORKSPACE,
  ...extra,
});

/** Every row a create writes: its thread, root message, task, needs, activity, event, revision and receipt. */
const boardRows = (database: DatabaseSync) =>
  [
    "board_threads",
    "board_messages",
    "board_tasks",
    "board_task_needs",
    "board_task_activity",
    "domain_events",
    "aggregate_revisions",
    "command_receipts",
  ].map((table) => count(database, table));

/** One more row in each table a create writes but the needs one. */
const createdOnce = (before: readonly number[], needs = 0) =>
  before.map((rows, index) => rows + (index === 3 ? needs : 1));

describe("board.task.create through the kernel", () => {
  it.effect(
    "refuses a Session's priority and another Workspace before any transaction, even for a command id already used",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = creation();
        expect((yield* create(store, parameters)).delivery).toBe("new");
        const after = boardRows(database);
        const worker = sessionCaller("session_01");
        const refusals = yield* Effect.forEach(
          [
            { ...parameters, priority: "urgent" as const },
            { ...parameters, workspaceId: OTHER_WORKSPACE },
          ],
          (changed) => refusalOf(create(store, changed, worker)),
        );
        expect(refusals).toEqual([
          {
            code: "role_denied",
            message: "A Session cannot set a task's priority; a person does.",
          },
          {
            code: "role_denied",
            message: "A Session reaches its own Workspace's board only.",
          },
        ]);
        expect(statusCode("role_denied")).toBe(403);
        const { operation, transactions } = counted(store.create);
        expect(
          yield* codeOf(
            createThrough(
              operation,
              { ...parameters, priority: "low" },
              worker,
            ),
          ),
        ).toBe("role_denied");
        expect(transactions()).toBe(0);
        expect(boardRows(database)).toEqual(after);
      }),
  );

  it.effect(
    "refuses an excess field before any transaction, even for a command id already used",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = creation();
        yield* create(store, parameters);
        const after = boardRows(database);
        const excess = { ...parameters, extra: 1 };
        expect(yield* codeOf(create(store, excess))).toBe("frame_invalid");
        const { operation, transactions } = counted(store.create);
        expect(yield* codeOf(createThrough(operation, excess))).toBe(
          "frame_invalid",
        );
        expect(transactions()).toBe(0);
        expect(boardRows(database)).toEqual(after);
      }),
  );

  it.effect(
    "creates once for a person or its own Session, replays a lost reply without a second task, refuses the command id for other input or actor, and keeps limits and needs",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const prerequisite = yield* createTask(store);
        const before = boardRows(database);
        const parameters = creation({
          labels: [{ key: "area", value: "docs" }],
          needs: [prerequisite.id],
          priority: "high",
        });
        const first = yield* create(store, parameters);
        expect(first.delivery).toBe("new");
        expect(first.task).toMatchObject({
          id: "task_k000003",
          priority: "high",
          revision: "1",
          state: "waiting",
        });
        expect(boardRows(database)).toEqual(createdOnce(before, 1));
        const after = boardRows(database);
        const retry = yield* create(store, parameters);
        expect(retry.delivery).toBe("duplicate");
        expect(retry.receipt).toEqual(first.receipt);
        expect(retry.task.id).toBe(first.task.id);
        expect(boardRows(database)).toEqual(after);
        const conflicts = yield* Effect.forEach(
          [
            create(store, { ...parameters, text: "Another task." }),
            create(store, { ...parameters, path: "ops" }),
            create(store, parameters, {
              actorId: "actor_person_02",
              principal: { id: "actor_person_02", kind: "person" },
            }),
          ],
          codeOf,
        );
        expect(conflicts).toEqual(
          Array.from({ length: 3 }, () => "storage_conflict"),
        );
        expect(statusCode("storage_conflict")).toBe(409);
        const refused = yield* Effect.forEach(
          [
            creation({ text: "x".repeat(20_000) }),
            creation({ needs: ["task_missing"] }),
            creation({ workspaceId: "workspace_missing" }),
          ],
          (changed) => codeOf(create(store, changed)),
        );
        expect(refused).toEqual([
          "board_limit_exceeded",
          "resource_not_found",
          "resource_not_found",
        ]);
        expect(boardRows(database)).toEqual(after);

        const worker = sessionCaller("session_01");
        const own = creation();
        const made = yield* create(store, own, worker);
        expect(made.delivery).toBe("new");
        expect(made.task).toMatchObject({ priority: "normal", state: "ready" });
        expect((yield* create(store, own, worker)).receipt.receiptId).toBe(
          made.receipt.receiptId,
        );
        expect(
          yield* codeOf(create(store, own, sessionCaller("session_02"))),
        ).toBe("storage_conflict");
        expect(boardRows(database)).toEqual(createdOnce(after));
      }),
  );

  it.effect(
    "commits ten synchronized duplicates once, and rolls back faults during the write and before commit so a retry commits",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = creation();
        const before = boardRows(database);
        database.exec(
          `CREATE TEMP TRIGGER kernel_fault BEFORE INSERT ON domain_events
           BEGIN SELECT RAISE(ABORT, 'injected fault'); END`,
        );
        expect(yield* codeOf(create(store, parameters))).toBe("storage_failed");
        expect(database.isTransaction).toBe(false);
        expect(boardRows(database)).toEqual(before);
        database.exec("DROP TRIGGER kernel_fault");
        let armed = true;
        onBeforeCommit(database, () => {
          if (armed) throw new Error("injected before-commit fault");
        });
        expect(yield* codeOf(create(store, parameters))).toBe("storage_failed");
        expect(database.isTransaction).toBe(false);
        expect(boardRows(database)).toEqual(before);
        armed = false;

        const latch = yield* Deferred.make<true>();
        const racing: BoardCreateOperation = {
          ...store.create,
          authorize: (caller, input) =>
            Deferred.await(latch).pipe(
              Effect.andThen(Effect.yieldNow),
              Effect.andThen(store.create.authorize(caller, input)),
            ),
        };
        const fibers = yield* Effect.forEach(Array.from({ length: 10 }), () =>
          Effect.forkChild(createThrough(racing, parameters)),
        );
        yield* Deferred.succeed(latch, true);
        const answers = yield* Fiber.joinAll(fibers);
        expect(answers.map((answer) => answer.delivery).sort()).toEqual([
          ...Array.from({ length: 9 }, () => "duplicate"),
          "new",
        ]);
        expect(
          new Set(answers.map((answer) => answer.receipt.receiptId)).size,
        ).toBe(1);
        expect(new Set(answers.map((answer) => answer.task.id)).size).toBe(1);
        expect(boardRows(database)).toEqual(createdOnce(before));
      }),
  );
});

/** An owner's update on the store's change path, which runs it through the kernel. */
const update = (
  store: BoardStore,
  parameters: BoardTaskUpdateParameters,
  caller: BoardCaller = OPERATOR,
) =>
  Effect.map(
    send(store, caller, { method: "board.task.update", parameters }),
    (result) => expectMethod(result, "board.task.update"),
  );

/** Every row an update writes: the task's, its root message and thread path, activity, event, revision and receipt. */
const updated = (database: DatabaseSync, taskId: string) => ({
  ...snapshot(database, taskId),
  message: database
    .prepare("SELECT body, labels FROM board_messages WHERE message_id = ?")
    .get(taskId),
  thread: database
    .prepare("SELECT path FROM board_threads WHERE thread_id = ?")
    .get(taskId),
  ticket: database
    .prepare(
      "SELECT priority, lease_expires_at FROM board_tasks WHERE thread_id = ?",
    )
    .get(taskId),
});

const CONTENT = {
  labels: [{ key: "area", value: "auth" }],
  path: "dev/auth",
  priority: "high",
  text: "Fix the login flow.\nKeep sessions.",
} as const;

describe("board.task.update through the kernel", () => {
  it.effect(
    "refuses a Session before any transaction, even for a command id already used",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = {
          ...(yield* openTask(store)),
          priority: "high" as const,
        };
        expect((yield* update(store, parameters)).delivery).toBe("new");
        const after = updated(database, parameters.taskId);
        const denied = yield* refusalOf(
          update(store, parameters, sessionCaller("session_01")),
        );
        expect(denied).toEqual({
          code: "role_denied",
          message: "A Session cannot update a task; the board's owner does.",
        });
        expect(statusCode("role_denied")).toBe(403);
        const { operation, transactions } = counted(store.update);
        expect(
          yield* codeOf(
            kernelCall(operation, {
              authenticate: Effect.succeed(sessionCaller("session_01")),
              input: parameters,
            }),
          ),
        ).toBe("role_denied");
        expect(transactions()).toBe(0);
        expect(updated(database, parameters.taskId)).toEqual(after);
      }),
  );

  it.effect(
    "decodes strictly before the lookup: an excess field, no field to change or an invalid path writes nothing",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = {
          ...(yield* openTask(store)),
          priority: "low" as const,
        };
        yield* update(store, parameters);
        const after = updated(database, parameters.taskId);
        const none = {
          commandId: command(),
          expectedRevision: "2",
          taskId: parameters.taskId,
        };
        const excess = { ...parameters, extra: 1 };
        const invalid: readonly BoardTaskUpdateParameters[] = [
          excess,
          none,
          { ...none, path: "Not A Path" },
        ];
        const codes = yield* Effect.forEach(invalid, (input) =>
          codeOf(update(store, input)),
        );
        expect(codes).toEqual(invalid.map(() => "frame_invalid"));
        expect(statusCode("frame_invalid")).toBe(400);
        const { operation, transactions } = counted(store.update);
        yield* Effect.forEach(invalid, (input) =>
          codeOf(
            kernelCall(operation, {
              authenticate: Effect.succeed(OPERATOR),
              input,
            }),
          ),
        );
        expect(transactions()).toBe(0);
        expect(updated(database, parameters.taskId)).toEqual(after);
      }),
  );

  it.effect(
    "rewrites the message, thread and task once, replays a lost reply, and refuses reuse, a stale revision, a wrong state and a limit without a write",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = { ...(yield* openTask(store)), ...CONTENT };
        const before = updated(database, parameters.taskId);
        const first = yield* update(store, parameters);
        expect(first.delivery).toBe("new");
        expect(first.task).toMatchObject({
          ...CONTENT,
          revision: "2",
          state: "ready",
          title: "Fix the login flow.",
        });
        const after = updated(database, parameters.taskId);
        expect(after.message).toEqual({
          body: CONTENT.text,
          labels: JSON.stringify(CONTENT.labels),
        });
        expect(after.thread).toEqual({ path: CONTENT.path });
        expect(after.ticket).toMatchObject({ priority: "high" });
        expect([after.activity, after.events, after.receipts]).toEqual([
          before.activity + 1,
          before.events + 1,
          before.receipts + 1,
        ]);
        const retry = yield* update(store, parameters);
        expect(retry.delivery).toBe("duplicate");
        expect(retry.receipt).toEqual(first.receipt);
        expect(retry.task.revision).toBe("2");
        const conflicts = yield* Effect.forEach(
          [
            update(store, { ...parameters, priority: "low" }),
            update(store, { ...parameters, as: "reviewer" }),
            update(store, parameters, {
              actorId: "actor_person_02",
              principal: { id: "actor_person_02", kind: "person" },
            }),
          ],
          codeOf,
        );
        expect(conflicts).toEqual(
          Array.from({ length: 3 }, () => "storage_conflict"),
        );
        const fresh = { commandId: command(), taskId: parameters.taskId };
        const refusals = yield* Effect.forEach(
          [
            { ...fresh, expectedRevision: "1", priority: "low" },
            { ...fresh, expectedRevision: "2", state: "in_review" },
            {
              ...fresh,
              expectedRevision: "2",
              text: "a".repeat(16 * 1024 + 1),
            },
          ] satisfies readonly BoardTaskUpdateParameters[],
          (input) => codeOf(update(store, input)),
        );
        expect(refusals).toEqual([
          "board_revision_conflict",
          "board_state_conflict",
          "board_limit_exceeded",
        ]);
        expect(statusCode("board_revision_conflict")).toBe(409);
        expect(updated(database, parameters.taskId)).toEqual(after);
        const { activity } = expectMethod(
          yield* send(store, OPERATOR, {
            method: "board.task.show",
            parameters: { taskId: parameters.taskId },
          }),
          "board.task.show",
        );
        expect(activity.map(({ fields, kind }) => ({ fields, kind }))).toEqual([
          { fields: undefined, kind: "created" },
          { fields: ["labels", "path", "priority", "text"], kind: "updated" },
        ]);
      }),
  );

  it.effect(
    "rolls back every table on a fault during the write and one before commit so a retry commits, and commits ten synchronized duplicates once",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const parameters = { ...(yield* openTask(store)), ...CONTENT };
        const before = updated(database, parameters.taskId);
        database.exec(
          `CREATE TEMP TRIGGER kernel_fault BEFORE INSERT ON domain_events
           BEGIN SELECT RAISE(ABORT, 'injected fault'); END`,
        );
        expect(yield* codeOf(update(store, parameters))).toBe("storage_failed");
        expect(database.isTransaction).toBe(false);
        expect(updated(database, parameters.taskId)).toEqual(before);
        database.exec("DROP TRIGGER kernel_fault");
        let armed = true;
        const seen: number[] = [];
        onBeforeCommit(database, (connection) => {
          if (!armed) return;
          seen.push(
            Number(
              connection
                .prepare(
                  "SELECT COUNT(*) AS n FROM command_receipts WHERE command_id = ?",
                )
                .get(parameters.commandId)?.n,
            ),
          );
          throw new Error("injected before-commit fault");
        });
        expect(yield* codeOf(update(store, parameters))).toBe("storage_failed");
        expect(seen).toEqual([1]);
        expect(database.isTransaction).toBe(false);
        expect(updated(database, parameters.taskId)).toEqual(before);
        armed = false;

        const latch = yield* Deferred.make<true>();
        const racing: BoardUpdateOperation = {
          ...store.update,
          authorize: (caller, input) =>
            Deferred.await(latch).pipe(
              Effect.andThen(Effect.yieldNow),
              Effect.andThen(store.update.authorize(caller, input)),
            ),
        };
        const fibers = yield* Effect.forEach(Array.from({ length: 10 }), () =>
          Effect.forkChild(
            kernelCall(racing, {
              authenticate: Effect.succeed(OPERATOR),
              input: parameters,
            }).pipe(
              Effect.map((result) => expectMethod(result, "board.task.update")),
            ),
          ),
        );
        yield* Deferred.succeed(latch, true);
        const answers = yield* Fiber.joinAll(fibers);
        expect(answers.map((answer) => answer.delivery).sort()).toEqual([
          ...Array.from({ length: 9 }, () => "duplicate"),
          "new",
        ]);
        expect(
          new Set(answers.map((answer) => answer.receipt.receiptId)).size,
        ).toBe(1);
        const after = updated(database, parameters.taskId);
        expect(after.task).toMatchObject({ revision: 2, state: "ready" });
        expect(after.thread).toEqual({ path: CONTENT.path });
        expect([after.activity, after.events, after.receipts]).toEqual([
          before.activity + 1,
          before.events + 1,
          before.receipts + 1,
        ]);
      }),
  );
});

/** An owner's needs replace on the store's change path, which runs it through the kernel. */
const replaceNeeds = (
  store: BoardStore,
  parameters: BoardTaskNeedsReplaceParameters,
  caller: BoardCaller = OPERATOR,
) =>
  Effect.map(
    send(store, caller, { method: "board.task.needs.replace", parameters }),
    (result) => expectMethod(result, "board.task.needs.replace"),
  );

/** Every row a needs replace writes: the task's, the board's graph, activity, event, revision and receipt. */
const needed = (database: DatabaseSync, taskId: string) => ({
  ...snapshot(database, taskId),
  graph: database
    .prepare(
      "SELECT task_id AS taskId, needed_task_id AS need FROM board_task_needs ORDER BY 1, 2",
    )
    .all(),
});

describe("board.task.needs.replace through the kernel", () => {
  it.effect(
    "refuses a Session before any transaction, even for a command id already used",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const open = yield* createTask(store);
        const parameters = { ...(yield* openTask(store)), needs: [open.id] };
        expect((yield* replaceNeeds(store, parameters)).delivery).toBe("new");
        const after = needed(database, parameters.taskId);
        const denied = yield* refusalOf(
          replaceNeeds(store, parameters, sessionCaller("session_01")),
        );
        expect(denied).toEqual({
          code: "role_denied",
          message:
            "A Session cannot replace a task's needs; the board's owner does.",
        });
        expect(statusCode("role_denied")).toBe(403);
        const { operation, transactions } = counted(store.needsReplace);
        expect(
          yield* codeOf(
            kernelCall(operation, {
              authenticate: Effect.succeed(sessionCaller("session_01")),
              input: parameters,
            }),
          ),
        ).toBe("role_denied");
        expect(transactions()).toBe(0);
        expect(needed(database, parameters.taskId)).toEqual(after);
      }),
  );

  it.effect(
    "decodes strictly before the lookup: an excess field, a need named twice or too many needs writes nothing",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const open = yield* createTask(store);
        const parameters = { ...(yield* openTask(store)), needs: [open.id] };
        yield* replaceNeeds(store, parameters);
        const after = needed(database, parameters.taskId);
        const fresh = {
          commandId: command(),
          expectedRevision: "2",
          taskId: parameters.taskId,
        };
        const excess = { ...parameters, extra: 1 };
        const invalid: readonly BoardTaskNeedsReplaceParameters[] = [
          excess,
          { ...fresh, needs: [open.id, open.id] },
          {
            ...fresh,
            needs: Array.from(
              { length: MAX_BOARD_TASK_NEEDS + 1 },
              (_, index) => `task_${String(index)}`,
            ),
          },
        ];
        const codes = yield* Effect.forEach(invalid, (input) =>
          codeOf(replaceNeeds(store, input)),
        );
        expect(codes).toEqual(invalid.map(() => "frame_invalid"));
        expect(statusCode("frame_invalid")).toBe(400);
        const { operation, transactions } = counted(store.needsReplace);
        yield* Effect.forEach(invalid, (input) =>
          codeOf(
            kernelCall(operation, {
              authenticate: Effect.succeed(OPERATOR),
              input,
            }),
          ),
        );
        expect(transactions()).toBe(0);
        expect(needed(database, parameters.taskId)).toEqual(after);
      }),
  );

  it.effect(
    "replaces the needs once, replays a lost reply, and refuses reuse, a cycle, a self need, an unknown or other board's need, a stale revision and a held task without a write",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const first = yield* createTask(store, { path: "dev" });
        const second = yield* createTask(store, {
          needs: [first.id],
          path: "docs",
        });
        const done = yield* finishTask(store, yield* createTask(store));
        const held = (yield* claimTask(store, yield* createTask(store))).task;
        const elsewhere = expectMethod(
          yield* send(store, OPERATOR, {
            method: "board.task.create",
            parameters: {
              commandId: command(),
              path: "dev",
              text: "Elsewhere.",
              workspaceId: OTHER_WORKSPACE,
            },
          }),
          "board.task.create",
        ).task;
        const parameters = {
          commandId: command(),
          expectedRevision: first.revision,
          needs: [done.id],
          taskId: first.id,
        };
        const before = needed(database, first.id);
        const replaced = yield* replaceNeeds(store, parameters);
        expect(replaced.delivery).toBe("new");
        expect(replaced.task).toMatchObject({
          needs: [done.id],
          revision: "2",
          state: "ready",
        });
        const after = needed(database, first.id);
        expect(before.graph).toEqual([{ need: first.id, taskId: second.id }]);
        expect(after.graph).toEqual([
          { need: done.id, taskId: first.id },
          { need: first.id, taskId: second.id },
        ]);
        expect([after.activity, after.events, after.receipts]).toEqual([
          before.activity + 1,
          before.events + 1,
          before.receipts + 1,
        ]);
        const retry = yield* replaceNeeds(store, parameters);
        expect(retry.delivery).toBe("duplicate");
        expect(retry.receipt).toEqual(replaced.receipt);
        expect(retry.task.revision).toBe("2");
        const conflicts = yield* Effect.forEach(
          [
            replaceNeeds(store, { ...parameters, needs: [] }),
            replaceNeeds(store, { ...parameters, as: "reviewer" }),
            replaceNeeds(store, parameters, {
              actorId: "actor_person_02",
              principal: { id: "actor_person_02", kind: "person" },
            }),
          ],
          codeOf,
        );
        expect(conflicts).toEqual(
          Array.from({ length: 3 }, () => "storage_conflict"),
        );
        const on = (needs: readonly string[], revision = "2") => ({
          commandId: command(),
          expectedRevision: revision,
          needs,
          taskId: first.id,
        });
        const refusals = yield* Effect.forEach(
          [
            on([done.id, second.id]),
            on([first.id]),
            on(["task_unknown"]),
            on([elsewhere.id]),
            on([], "1"),
            {
              commandId: command(),
              expectedRevision: held.revision,
              needs: [],
              taskId: held.id,
            },
          ],
          (input) => refusalOf(replaceNeeds(store, input)),
        );
        expect(refusals.map(({ code }) => code)).toEqual([
          "board_needs_invalid",
          "board_needs_invalid",
          "resource_not_found",
          "resource_not_found",
          "board_revision_conflict",
          "board_state_conflict",
        ]);
        expect(refusals.slice(0, 2).map(({ message }) => message)).toEqual([
          `The board's task graph contains a cycle through \`${first.id}\`.`,
          `The board's task graph contains a self dependency: \`${first.id}\`.`,
        ]);
        expect(statusCode("board_needs_invalid")).toBe(422);
        expect(needed(database, first.id)).toEqual(after);
        const { activity } = expectMethod(
          yield* send(store, OPERATOR, {
            method: "board.task.show",
            parameters: { taskId: first.id },
          }),
          "board.task.show",
        );
        expect(activity.map(({ kind }) => kind)).toEqual([
          "created",
          "needs.replaced",
        ]);
      }),
  );

  it.effect(
    "rolls back the graph and every other table on a fault during the write and one before commit so a retry commits, and commits ten synchronized duplicates once",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const open = yield* createTask(store);
        const parameters = { ...(yield* openTask(store)), needs: [open.id] };
        const before = needed(database, parameters.taskId);
        database.exec(
          `CREATE TEMP TRIGGER kernel_fault BEFORE INSERT ON domain_events
           BEGIN SELECT RAISE(ABORT, 'injected fault'); END`,
        );
        expect(yield* codeOf(replaceNeeds(store, parameters))).toBe(
          "storage_failed",
        );
        expect(database.isTransaction).toBe(false);
        expect(needed(database, parameters.taskId)).toEqual(before);
        database.exec("DROP TRIGGER kernel_fault");
        let armed = true;
        const seen: number[] = [];
        onBeforeCommit(database, (connection) => {
          if (!armed) return;
          seen.push(
            Number(
              connection
                .prepare(
                  "SELECT COUNT(*) AS n FROM board_task_needs WHERE task_id = ?",
                )
                .get(parameters.taskId)?.n,
            ),
          );
          throw new Error("injected before-commit fault");
        });
        expect(yield* codeOf(replaceNeeds(store, parameters))).toBe(
          "storage_failed",
        );
        expect(seen).toEqual([1]);
        expect(database.isTransaction).toBe(false);
        expect(needed(database, parameters.taskId)).toEqual(before);
        armed = false;

        const latch = yield* Deferred.make<true>();
        const racing: BoardNeedsReplaceOperation = {
          ...store.needsReplace,
          authorize: (caller, input) =>
            Deferred.await(latch).pipe(
              Effect.andThen(Effect.yieldNow),
              Effect.andThen(store.needsReplace.authorize(caller, input)),
            ),
        };
        const fibers = yield* Effect.forEach(Array.from({ length: 10 }), () =>
          Effect.forkChild(
            kernelCall(racing, {
              authenticate: Effect.succeed(OPERATOR),
              input: parameters,
            }).pipe(
              Effect.map((result) =>
                expectMethod(result, "board.task.needs.replace"),
              ),
            ),
          ),
        );
        yield* Deferred.succeed(latch, true);
        const answers = yield* Fiber.joinAll(fibers);
        expect(answers.map((answer) => answer.delivery).sort()).toEqual([
          ...Array.from({ length: 9 }, () => "duplicate"),
          "new",
        ]);
        expect(
          new Set(answers.map((answer) => answer.receipt.receiptId)).size,
        ).toBe(1);
        const after = needed(database, parameters.taskId);
        expect(after.task).toMatchObject({ revision: 2, state: "waiting" });
        expect(after.graph).toEqual([
          { need: open.id, taskId: parameters.taskId },
        ]);
        expect([after.activity, after.events, after.receipts]).toEqual([
          before.activity + 1,
          before.events + 1,
          before.receipts + 1,
        ]);
      }),
  );
});
