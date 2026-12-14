import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { afterEach, describe, expect } from "vitest";

import type {
  BoardCaller,
  BoardKernelRequest,
  BoardResult,
} from "./contract.js";
import { type BoardStore, callBoardKernel } from "./store.js";
import {
  boardDatabase,
  boardStore,
  codeOf,
  OPERATOR,
  sessionCaller,
  WORKSPACE,
} from "./testing/store.js";
import { changeTask, createTask } from "./testing/task.js";
import { command } from "./testing/thread.js";

/**
 * Every board operation the kernel runs decodes its whole request with the
 * protocol payload schema before the kernel and its writer lock, on both
 * call paths: the store's change path and the Node's route.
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
  const semaphore = Semaphore.makeUnsafe(1);
  return {
    database: fixture.database,
    semaphore,
    store: boardStore(fixture.database, "r", semaphore),
  };
};

const count = (database: DatabaseSync, table: string): number =>
  Number(database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n ?? -1);

/** Every row a board change writes. */
const rows = (database: DatabaseSync) => ({
  activity: count(database, "board_task_activity"),
  events: count(database, "domain_events"),
  needs: count(database, "board_task_needs"),
  receipts: count(database, "command_receipts"),
  revisions: count(database, "aggregate_revisions"),
  tasks: database
    .prepare(
      "SELECT thread_id, state, revision, priority FROM board_tasks ORDER BY 1",
    )
    .all(),
});

/** An open task's change parameters, with a fresh command id. */
const opening = (store: BoardStore) =>
  Effect.map(createTask(store), (task) => ({
    commandId: command(),
    expectedRevision: task.revision,
    taskId: task.id,
  }));

/** One valid request for each operation the kernel runs, each on its own task. */
const kernelRequests = (store: BoardStore) =>
  Effect.gen(function* () {
    const needed = yield* createTask(store);
    const cancelled = yield* createTask(store);
    const reopened = yield* changeTask(store, cancelled, "board.task.cancel");
    const requests: readonly BoardKernelRequest[] = [
      {
        method: "board.task.assign",
        parameters: {
          ...(yield* opening(store)),
          personAssignee: "person_01",
        },
      },
      { method: "board.task.cancel", parameters: yield* opening(store) },
      {
        method: "board.task.create",
        parameters: {
          commandId: command(),
          path: "dev",
          text: "Do the work.",
          workspaceId: WORKSPACE,
        },
      },
      {
        method: "board.task.needs.replace",
        parameters: { ...(yield* opening(store)), needs: [needed.id] },
      },
      {
        method: "board.task.reopen",
        parameters: {
          commandId: command(),
          expectedRevision: reopened.revision,
          taskId: cancelled.id,
        },
      },
      {
        method: "board.task.update",
        parameters: { ...(yield* opening(store)), priority: "high" },
      },
    ];
    return requests;
  });

/** The request with a key the protocol schema does not name, at the top level. */
const withExtraKey = <TRequest extends BoardKernelRequest>(
  request: TRequest,
): TRequest => ({ ...request, extra: true });

/** A change's delivery and receipt; every operation the kernel runs answers both. */
const delivered = (result: BoardResult) => {
  if (!("delivery" in result) || !("receipt" in result))
    throw new Error(`${result.method} answered no receipt.`);
  return { delivery: result.delivery, receipt: result.receipt };
};

describe("board kernel requests decode whole before the writer lock", () => {
  // Each refusal answers while the test holds the writer lock; one that
  // waited for it would hang on the test clock until Vitest's timeout.
  it.effect(
    "refuses an extra top-level key as frame_invalid with no write, on both call paths",
    () =>
      Effect.gen(function* () {
        const { database, semaphore, store } = setup();
        const requests = (yield* kernelRequests(store)).map(withExtraKey);
        expect(requests.map(({ method }) => method)).toEqual([
          "board.task.assign",
          "board.task.cancel",
          "board.task.create",
          "board.task.needs.replace",
          "board.task.reopen",
          "board.task.update",
        ]);
        const before = rows(database);
        const route = (request: BoardKernelRequest, caller: BoardCaller) =>
          callBoardKernel(store, Effect.succeed(caller), request);
        const bySession = requests
          .filter(({ method }) => method === "board.task.create")
          .map((request) => store.mutate(sessionCaller("session_01"), request));
        const codes = yield* semaphore.withPermit(
          Effect.forEach(
            [
              ...requests.map((request) => store.mutate(OPERATOR, request)),
              ...requests.map((request) => route(request, OPERATOR)),
              ...bySession,
            ],
            codeOf,
          ),
        );
        expect(codes).toEqual(codes.map(() => "frame_invalid"));
        expect(codes).toHaveLength(13);
        expect(rows(database)).toEqual(before);
      }),
  );

  it.effect(
    "answers a valid request as before: one new receipt, then its duplicate",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const requests = yield* kernelRequests(store);
        const before = rows(database);
        const answers = yield* Effect.forEach(requests, (request) =>
          Effect.all([
            Effect.map(store.mutate(OPERATOR, request), delivered),
            Effect.map(
              callBoardKernel(store, Effect.succeed(OPERATOR), request),
              delivered,
            ),
          ]),
        );
        answers.forEach(([first, retry]) => {
          expect([first.delivery, retry.delivery]).toEqual([
            "new",
            "duplicate",
          ]);
          expect(retry.receipt).toEqual(first.receipt);
        });
        expect(answers).toHaveLength(6);
        expect(count(database, "command_receipts")).toBe(
          before.receipts + requests.length,
        );
      }),
  );
});
