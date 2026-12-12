import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Deferred, Effect, Fiber } from "effect";
import { afterEach, describe, expect } from "vitest";

import { kernelCall } from "../kernel/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { admitRequest, statusCode } from "../runtime/node-api/request/index.js";
import { onBeforeCommit } from "../storage/transaction/index.js";

import type { BoardCaller } from "./contract.js";
import type { BoardCancelOperation, BoardStore } from "./store.js";
import {
  boardDatabase,
  boardStore,
  codeOf,
  expectMethod,
  OPERATOR,
  sessionCaller,
} from "./testing/store.js";
import { claimTask, createTask } from "./testing/task.js";
import { command } from "./testing/thread.js";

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

/** The store's cancel with a count of the transactions it opened. */
const counted = (store: BoardStore) => {
  let transactions = 0;
  const operation: BoardCancelOperation = {
    ...store.cancel,
    transact: (caller, body) =>
      Effect.suspend(() => {
        transactions += 1;
        return store.cancel.transact(caller, body);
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
        const { operation, transactions } = counted(store);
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
        const { operation, transactions } = counted(store);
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
