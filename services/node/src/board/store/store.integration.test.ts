import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import { Effect, Semaphore } from "effect";
import { afterEach, describe, expect } from "vitest";

import {
  executeBoardRequest,
  executeSessionBoardRequest,
} from "../application/index.js";
import {
  BOARD_KERNEL_METHODS,
  type BoardKernelRequest,
  type BoardResult,
} from "../contract/index.js";
import {
  boardDatabase,
  boardStore,
  codeOf,
  OPERATOR,
  OTHER_WORKSPACE,
} from "../testing/store.js";
import { changeTask, createTask } from "../testing/task.js";
import { command } from "../testing/thread.js";

import type { BoardStore } from "./store.js";

/**
 * `callBoardKernel`, the helper both board entries share for the
 * operations the kernel runs: the operator's route (`executeBoardRequest`)
 * and a Session's request (`executeSessionBoardRequest`, through the
 * store's `mutate`). It authenticates, then decodes the whole request with
 * the protocol payload schema, and then reaches the kernel and its
 * writer lock.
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
  const store = boardStore(fixture.database, "r", semaphore);
  return { database: fixture.database, semaphore, store };
};

const count = (database: DatabaseSync, table: string): number =>
  Number(database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n ?? -1);

const BOARD_TABLES = [
  "aggregate_revisions",
  "board_messages",
  "board_task_activity",
  "board_task_needs",
  "board_tasks",
  "board_threads",
  "boards",
  "command_receipts",
  "domain_events",
] as const;

/** The row counts of the tables a board kernel change inserts into, and each task's state, revision and priority. */
const rows = (database: DatabaseSync) => ({
  counts: BOARD_TABLES.map((table) => [table, count(database, table)]),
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

/** One valid request for each method in `BOARD_KERNEL_METHODS`, each on its own task; the create targets the other Workspace, which has no board yet. */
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
          workspaceId: OTHER_WORKSPACE,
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
    expect(requests.map(({ method }) => method)).toEqual([
      ...BOARD_KERNEL_METHODS,
    ]);
    return requests;
  });

/** The request with a key the protocol schema does not name, at the top level. */
const withExtraKey = <TRequest extends BoardKernelRequest>(
  request: TRequest,
): TRequest => ({ ...request, extra: true });

/** The operator's route, as the Node runs it; `credential` is an Invocation attachment, which it refuses. */
const route = (
  store: BoardStore,
  request: BoardKernelRequest,
  credential?: Uint8Array,
) =>
  executeBoardRequest({ board: store, profile: "test" }, request, credential);

/** A Session of the other Workspace, through its own credential, as the Node runs it. */
const bySession = (store: BoardStore, request: BoardKernelRequest) =>
  executeSessionBoardRequest(
    store,
    {
      actorId: "actor_session_01",
      role: "worker",
      sessionId: "session_01",
      workspaceId: OTHER_WORKSPACE,
    },
    request,
  );

/** A store member the kernel runs: it names its method and opens its own transaction. */
const isKernelOperation = (
  value: unknown,
): value is { readonly method: string } =>
  typeof value === "object" &&
  value !== null &&
  "method" in value &&
  typeof value.method === "string" &&
  "transact" in value &&
  typeof value.transact === "function";

/** A change's delivery and receipt; every operation the kernel runs answers both. */
const delivered = (result: BoardResult) => {
  if (!("delivery" in result) || !("receipt" in result))
    throw new Error(`${result.method} answered no receipt.`);
  return { delivery: result.delivery, receipt: result.receipt };
};

describe("callBoardKernel through the operator's route and a Session's request", () => {
  it("registers a kernel operation for each listed method and no other, each in the registry", () => {
    const { store } = setup();
    const kernel = Object.values(store).flatMap((value: unknown) =>
      isKernelOperation(value) ? [value.method] : [],
    );
    expect(kernel.toSorted()).toEqual([...BOARD_KERNEL_METHODS].toSorted());
    const registered = new Set(
      MAIA_FEATURE_OPERATIONS.map(({ method }) => method),
    );
    expect(BOARD_KERNEL_METHODS.filter((m) => !registered.has(m))).toEqual([]);
  });

  // The refusals below answer while the test holds the writer lock; one
  // that waited for it would hang on the test clock until Vitest's timeout.
  it.effect(
    "authenticates first: the route answers an unauthenticated request with an extra top-level key with the auth refusal, with no write",
    () =>
      Effect.gen(function* () {
        const { database, semaphore, store } = setup();
        const requests = (yield* kernelRequests(store)).map(withExtraKey);
        const before = rows(database);
        const codes = yield* semaphore.withPermit(
          Effect.forEach(requests, (request) =>
            codeOf(route(store, request, new Uint8Array([1]))),
          ),
        );
        expect(codes).toEqual(
          BOARD_KERNEL_METHODS.map(() => "authentication_failed"),
        );
        expect(rows(database)).toEqual(before);
      }),
  );

  it.effect(
    "decodes the whole request before the writer lock: an extra top-level key is frame_invalid with no write, on the route, a Session's request and the store's change path",
    () =>
      Effect.gen(function* () {
        const { database, semaphore, store } = setup();
        const requests = (yield* kernelRequests(store)).map(withExtraKey);
        const sessionCreate = requests.filter(
          ({ method }) => method === "board.task.create",
        );
        const before = rows(database);
        const codes = yield* semaphore.withPermit(
          Effect.forEach(
            [
              ...requests.map((request) => route(store, request)),
              ...sessionCreate.map((request) => bySession(store, request)),
              ...requests.map((request) => store.mutate(OPERATOR, request)),
            ],
            codeOf,
          ),
        );
        expect(codes).toEqual(
          [...requests, ...sessionCreate, ...requests].map(
            () => "frame_invalid",
          ),
        );
        expect(rows(database)).toEqual(before);
      }),
  );

  it.effect(
    "writes a valid request once through the route, then replays it through the store as a duplicate that writes nothing",
    () =>
      Effect.gen(function* () {
        const { database, store } = setup();
        const requests = yield* kernelRequests(store);
        const before = count(database, "command_receipts");
        const boards = count(database, "boards");

        const first = yield* Effect.forEach(requests, (request) =>
          Effect.map(route(store, request), delivered),
        );
        expect(first.map(({ delivery }) => delivery)).toEqual(
          requests.map(() => "new"),
        );
        expect(count(database, "command_receipts")).toBe(
          before + requests.length,
        );
        expect(count(database, "boards")).toBe(boards + 1);

        const written = rows(database);
        const replays = yield* Effect.forEach(requests, (request) =>
          Effect.map(store.mutate(OPERATOR, request), delivered),
        );
        expect(replays.map(({ delivery }) => delivery)).toEqual(
          requests.map(() => "duplicate"),
        );
        expect(replays.map(({ receipt }) => receipt)).toEqual(
          first.map(({ receipt }) => receipt),
        );
        expect(rows(database)).toEqual(written);
      }),
  );
});
