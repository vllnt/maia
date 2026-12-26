import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants, DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Deferred, Effect, Exit, Fiber, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { kernelCall, type KernelOperation } from "../../kernel/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  admitRequest,
  statusCode,
} from "../../runtime/node-api/request/index.js";
import { makePreviewProofs } from "../../session/preview-proof/index.js";
import { onBeforeCommit } from "../../storage/transaction/index.js";
import {
  makeMigratedTestDatabaseFile,
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../testing/database/index.js";
import type { GoalCaller, GoalRequest, GoalResult } from "../records/index.js";
import {
  insertSession,
  markGoal,
  OPERATOR,
  updateGoal,
} from "../testing/store-fixture.js";

import {
  type GoalDatabaseOperations,
  type GoalKernelOperation,
  makeGoalDatabaseOperations,
} from "./database-operations.js";

/**
 * `goal.mark` through the kernel: the command lookup, the compare-and-set of
 * the line, its `goal.changed` event, the revision it advances and its
 * receipt share one immediate transaction under the Node's writer lock,
 * after strict decoding and the check that a Session never marks its own goal.
 */

const START = Date.parse("2026-11-22T10:00:00.000Z");
const PERSON: GoalCaller = { actorId: OPERATOR };
const PARENT: GoalCaller = {
  actingSessionId: "session_01",
  actorId: "actor_session_01",
};

/** `session_01` runs `session_02` as its child, whose goal has two open lines at revision 1. */
const seedOn = (database: DatabaseSync) =>
  Effect.gen(function* () {
    insertSession(database, "session_01");
    insertSession(database, "session_02");
    insertSession(database, "session_03");
    database.exec("PRAGMA foreign_keys = OFF");
    database.exec(`INSERT INTO session_lineage(session_id, role, parent_session_id, depth)
    VALUES ('session_01', 'orchestrator', NULL, 1),
      ('session_02', 'worker', 'session_01', 2)`);
    database.exec("PRAGMA foreign_keys = ON");
    const semaphore = yield* Semaphore.make(1);
    const operations = makeGoalDatabaseOperations({
      database,
      previewProofs: makePreviewProofs(),
      semaphore,
    });
    const run = (request: GoalRequest, caller: GoalCaller = PERSON) =>
      operations.executeGoalRequest(
        caller.actorId,
        request,
        caller.actingSessionId,
      );
    yield* run({
      method: "goal.set",
      parameters: {
        commandId: "command_set",
        dod: [{ text: "Tests pass." }, { text: "Docs updated." }],
        sessionId: "session_02",
        text: "Ship the slice.",
      },
    });
    return { database, operations, run, semaphore };
  });

const setup = Effect.andThen(
  TestClock.setTime(START),
  Effect.suspend(() => seedOn(makeSessionTestDatabase())),
);

const markOf = (line: number, revision = "1") =>
  markGoal({ expectedRevision: revision, line, sessionId: "session_02" })
    .parameters;

const mark = (
  operation: GoalKernelOperation<"goal.mark">,
  input: unknown,
  caller: GoalCaller = PERSON,
) => kernelCall(operation, { authenticate: Effect.succeed(caller), input });

const codeOf = <TValue>(
  effect: Effect.Effect<TValue, { readonly code: string }>,
) => Effect.map(Effect.flip(effect), ({ code }) => code);

/** A mark operation with a count of the transactions it opened. */
const counted = (source: GoalKernelOperation<"goal.mark">) => {
  let transactions = 0;
  const operation: GoalKernelOperation<"goal.mark"> = {
    ...source,
    transact: (caller, body) =>
      Effect.suspend(() => {
        transactions += 1;
        return source.transact(caller, body);
      }),
  };
  return { operation, transactions: () => transactions };
};

const count = (database: DatabaseSync, table: string): number =>
  Number(database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n);

/** Every row a mark writes, and the goal's own row. */
const snapshot = (database: DatabaseSync) => ({
  aggregate: database
    .prepare(
      "SELECT revision FROM aggregate_revisions WHERE aggregate_id = 'session_02'",
    )
    .all(),
  events: count(database, "domain_events"),
  goal: database
    .prepare(
      "SELECT revision, state, dod_json FROM session_goals WHERE session_id = 'session_02'",
    )
    .get(),
  goals: database
    .prepare(
      "SELECT session_id, revision, state, text FROM session_goals ORDER BY session_id",
    )
    .all(),
  receipts: count(database, "command_receipts"),
  versions: count(database, "session_goal_versions"),
});

const marked = (result: GoalResult) => {
  if (result.method !== "goal.mark") throw new Error(result.method);
  return result;
};

describe("goal.mark through the kernel", () => {
  it.effect(
    "replays a lost reply's receipt and refuses the command id for other input or another actor",
    () =>
      Effect.gen(function* () {
        const { database, operations } = yield* setup;
        const first = marked(
          yield* mark(operations.kernel["goal.mark"], markOf(1)),
        );
        expect(first.delivery).toBe("new");
        expect(first.goal.revision).toBe("2");
        expect(first.goal.dod[0]?.done).toEqual({
          at: new Date(START).toISOString(),
          by: OPERATOR,
          evidence: "commit 1111111",
        });
        const after = snapshot(database);
        const retry = marked(
          yield* mark(operations.kernel["goal.mark"], markOf(1)),
        );
        expect(retry.delivery).toBe("duplicate");
        expect(retry.receipt).toEqual(first.receipt);
        expect(retry.goal).toEqual(first.goal);
        expect(snapshot(database)).toEqual(after);
        const reused = yield* Effect.forEach(
          [
            { ...markOf(1), evidence: "commit 2222222" },
            { ...markOf(1), line: 2 },
            { ...markOf(1), expectedRevision: "2" },
          ],
          (changed) => codeOf(mark(operations.kernel["goal.mark"], changed)),
        );
        expect(reused).toEqual([
          "storage_conflict",
          "storage_conflict",
          "storage_conflict",
        ]);
        expect(
          yield* codeOf(
            mark(operations.kernel["goal.mark"], markOf(1), PARENT),
          ),
        ).toBe("storage_conflict");
        expect(statusCode("storage_conflict")).toBe(409);
        expect(snapshot(database)).toEqual(after);
      }),
  );

  it.effect(
    "commits ten synchronized duplicates once and answers nine with the same receipt",
    () =>
      Effect.gen(function* () {
        const { database, operations } = yield* setup;
        const before = snapshot(database);
        const latch = yield* Deferred.make<true>();
        const racing: GoalKernelOperation<"goal.mark"> = {
          ...operations.kernel["goal.mark"],
          authorize: (caller, input) =>
            Deferred.await(latch).pipe(
              Effect.andThen(Effect.yieldNow),
              Effect.andThen(
                operations.kernel["goal.mark"].authorize(caller, input),
              ),
            ),
        };
        const fibers = yield* Effect.forEach(Array.from({ length: 10 }), () =>
          Effect.forkChild(Effect.map(mark(racing, markOf(1)), marked)),
        );
        yield* Deferred.succeed(latch, true);
        const answers = yield* Fiber.joinAll(fibers);
        expect(
          answers.filter((answer) => answer.delivery === "new"),
        ).toHaveLength(1);
        expect(
          new Set(answers.map((answer) => answer.receipt.receiptId)).size,
        ).toBe(1);
        const after = snapshot(database);
        expect(after.goal).toMatchObject({ revision: 2 });
        expect([after.events, after.receipts]).toEqual([
          before.events + 1,
          before.receipts + 1,
        ]);
      }),
  );

  it.effect(
    "lets one of a mark and an update at the same revision commit and refuses the other as stale",
    () =>
      Effect.gen(function* () {
        const { database, operations, run } = yield* setup;
        const latch = yield* Deferred.make<true>();
        const gated = (effect: Effect.Effect<GoalResult, NodeRuntimeError>) =>
          Effect.forkChild(
            Deferred.await(latch).pipe(
              Effect.andThen(Effect.yieldNow),
              Effect.andThen(effect),
              Effect.flip,
              Effect.map(({ code }) => [code]),
              Effect.catch(() => Effect.succeed([])),
            ),
          );
        const marking = yield* gated(
          mark(operations.kernel["goal.mark"], markOf(1)),
        );
        const updating = yield* gated(
          run(updateGoal({ expectedRevision: "1", sessionId: "session_02" })),
        );
        yield* Deferred.succeed(latch, true);
        const failures = (yield* Fiber.joinAll([marking, updating])).flat();
        expect(failures).toEqual(["storage_conflict"]);
        expect(snapshot(database).goal).toMatchObject({ revision: 2 });
      }),
  );

  it.effect(
    "refuses an excess field before any transaction, even for a command id already used",
    () =>
      Effect.gen(function* () {
        const { database, operations } = yield* setup;
        yield* mark(operations.kernel["goal.mark"], markOf(1));
        const after = snapshot(database);
        const { operation, transactions } = counted(
          operations.kernel["goal.mark"],
        );
        expect(yield* codeOf(mark(operation, { ...markOf(1), extra: 1 }))).toBe(
          "frame_invalid",
        );
        expect(yield* codeOf(mark(operation, { ...markOf(1), line: 0 }))).toBe(
          "frame_invalid",
        );
        expect(statusCode("frame_invalid")).toBe(400);
        expect(transactions()).toBe(0);
        const admitted = yield* codeOf(
          admitRequest(
            {
              kind: "request",
              messageId: "request_mark",
              payload: {
                method: "goal.mark",
                parameters: { ...markOf(1), extra: 1 },
              },
              protocolVersion: MAIA_PROTOCOL_VERSION,
            },
            [MAIA_PROTOCOL_VERSION],
          ),
        );
        expect(admitted).toBe("frame_invalid");
        expect(snapshot(database)).toEqual(after);
      }),
  );

  it.effect(
    "refuses a stale revision, a missing line, a line already done and a goal stream that moved, and writes nothing",
    () =>
      Effect.gen(function* () {
        const { database, operations } = yield* setup;
        yield* mark(operations.kernel["goal.mark"], markOf(1));
        const before = snapshot(database);
        const refusals = yield* Effect.forEach(
          [
            { ...markOf(2), commandId: "command_stale" },
            { ...markOf(3, "2"), commandId: "command_missing" },
            { ...markOf(1, "2"), commandId: "command_done" },
          ],
          (input) => codeOf(mark(operations.kernel["goal.mark"], input)),
        );
        expect(refusals).toEqual([
          "storage_conflict",
          "resource_not_found",
          "storage_conflict",
        ]);
        expect(snapshot(database)).toEqual(before);
        database.exec(
          "UPDATE aggregate_revisions SET revision = 9 WHERE aggregate_id = 'session_02'",
        );
        const moved = snapshot(database);
        expect(
          yield* codeOf(
            mark(operations.kernel["goal.mark"], {
              ...markOf(2, "2"),
              commandId: "command_moved",
            }),
          ),
        ).toBe("storage_conflict");
        expect(snapshot(database)).toEqual(moved);
      }),
  );

  it.effect(
    "rolls back a fault during the write and one before commit, then a retry of the same command commits",
    () =>
      Effect.gen(function* () {
        const { database, operations } = yield* setup;
        const before = snapshot(database);
        database.exec(
          `CREATE TEMP TRIGGER kernel_fault BEFORE INSERT ON domain_events
           BEGIN SELECT RAISE(ABORT, 'injected fault'); END`,
        );
        const fault = yield* Effect.flip(
          mark(operations.kernel["goal.mark"], markOf(1)),
        );
        expect(fault.code).toBe("storage_failed");
        expect(fault.message).toBe("The goal request could not be completed.");
        expect(database.isTransaction).toBe(false);
        expect(snapshot(database)).toEqual(before);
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
                .get(markOf(1).commandId)?.n,
            ),
          );
          throw new Error("injected before-commit fault");
        });
        expect(
          yield* codeOf(mark(operations.kernel["goal.mark"], markOf(1))),
        ).toBe("storage_failed");
        expect(seen).toEqual([1]);
        expect(database.isTransaction).toBe(false);
        expect(snapshot(database)).toEqual(before);
        armed = false;

        const retried = marked(
          yield* mark(operations.kernel["goal.mark"], markOf(1)),
        );
        expect(retried.delivery).toBe("new");
        expect(retried.goal.revision).toBe("2");
      }),
  );

  it.effect(
    "refuses a Session its own goal before any transaction, and its parent marks the line as itself",
    () =>
      Effect.gen(function* () {
        const { database, operations } = yield* setup;
        const { operation, transactions } = counted(
          operations.kernel["goal.mark"],
        );
        const own = yield* codeOf(
          mark(operation, markOf(1), {
            actingSessionId: "session_02",
            actorId: "actor_session_02",
          }),
        );
        expect(own).toBe("role_denied");
        expect(statusCode("role_denied")).toBe(403);
        expect(transactions()).toBe(0);
        const byParent = marked(yield* mark(operation, markOf(1), PARENT));
        expect(byParent.goal.dod[0]?.done?.by).toBe(PARENT.actorId);
        expect(transactions()).toBe(1);
        expect(snapshot(database).goal).toMatchObject({ revision: 2 });
      }),
  );
});

/** The child's own credential, which never marks its own goal. */
const SELF: GoalCaller = {
  actingSessionId: "session_02",
  actorId: "actor_session_02",
};

describe("goal.mark on the goal request path", () => {
  // Each refusal answers while the test holds the writer lock; one that
  // waited for it would hang, and Vitest's timeout fails the test.
  it.effect(
    "decodes the whole request first: a refused or malformed mark answers without the writer lock and writes nothing",
    () =>
      Effect.gen(function* () {
        const { database, run, semaphore } = yield* setup;
        const before = snapshot(database);
        const extraKey = {
          extra: true,
          method: "goal.mark" as const,
          parameters: markOf(1),
        };
        const codes = yield* semaphore.withPermit(
          Effect.forEach(
            [
              run({ method: "goal.mark", parameters: markOf(1) }, SELF),
              run({
                method: "goal.mark",
                parameters: { ...markOf(1), line: 0 },
              }),
              run(extraKey),
              run(extraKey, SELF),
            ],
            codeOf,
          ),
        );
        expect(codes).toEqual([
          "role_denied",
          "frame_invalid",
          "frame_invalid",
          "frame_invalid",
        ]);
        expect(snapshot(database)).toEqual(before);
      }),
  );

  it.effect(
    "marks through the request path once and replays the retry, as the person or the parent",
    () =>
      Effect.gen(function* () {
        const { run } = yield* setup;
        const first = marked(
          yield* run({ method: "goal.mark", parameters: markOf(1) }),
        );
        const retry = marked(
          yield* run({ method: "goal.mark", parameters: markOf(1) }),
        );
        expect([first.delivery, retry.delivery]).toEqual(["new", "duplicate"]);
        expect(retry.receipt).toEqual(first.receipt);
        const parent = marked(
          yield* run(
            {
              method: "goal.mark",
              parameters: { ...markOf(2, "2"), commandId: "command_parent" },
            },
            PARENT,
          ),
        );
        expect(parent.goal.dod[1]?.done?.by).toBe(PARENT.actorId);
        expect(parent.goal.revision).toBe("3");
      }),
  );
});

describe("goal.mark refusal precedence on the goal request path", () => {
  it.effect(
    "answers competing faults in the order decode, own goal, command lookup, Session, revision, line, and writes nothing",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* setup;
        yield* run({ method: "goal.mark", parameters: markOf(1) });
        const before = snapshot(database);
        const excess = { ...markOf(3, "1"), extra: 1 };
        const cases: readonly (readonly [
          ReturnType<typeof markOf>,
          GoalCaller,
        ])[] = [
          [{ ...markOf(3, "1"), line: 0 }, SELF],
          [excess, SELF],
          [{ ...markOf(1), line: 0 }, PERSON],
          [markOf(1), SELF],
          [{ ...markOf(3, "1"), commandId: "command_self" }, SELF],
          [{ ...markOf(1), evidence: "commit 3333333", line: 3 }, PERSON],
          [
            {
              ...markOf(3, "1"),
              commandId: "command_ghost",
              sessionId: "session_09",
            },
            PERSON,
          ],
          [{ ...markOf(3, "1"), commandId: "command_stale" }, PERSON],
          [{ ...markOf(3, "2"), commandId: "command_missing" }, PERSON],
        ];
        const codes = yield* Effect.forEach(cases, ([parameters, caller]) =>
          codeOf(run({ method: "goal.mark", parameters }, caller)),
        );
        expect(codes).toEqual([
          "frame_invalid",
          "frame_invalid",
          "frame_invalid",
          "role_denied",
          "role_denied",
          "storage_conflict",
          "resource_not_found",
          "storage_conflict",
          "resource_not_found",
        ]);
        expect(snapshot(database)).toEqual(before);
      }),
  );
});

/**
 * The other four goal changes take the same kernel path as a mark: one
 * immediate transaction for the command lookup and the change, after
 * strict decoding and the own-goal check.
 */
const CHANGES = [
  {
    method: "goal.set",
    parameters: {
      commandId: "command_set_03",
      dod: [{ text: "Docs written." }],
      sessionId: "session_03",
      text: "Write the docs.",
    },
  },
  {
    method: "goal.update",
    parameters: {
      commandId: "command_update",
      expectedRevision: "1",
      sessionId: "session_02",
      text: "Ship the slice and its docs.",
    },
  },
  {
    method: "goal.transition",
    parameters: {
      commandId: "command_block",
      expectedRevision: "1",
      sessionId: "session_02",
      state: "blocked",
    },
  },
  {
    method: "goal.clear",
    parameters: {
      commandId: "command_clear",
      expectedRevision: "1",
      sessionId: "session_02",
    },
  },
] as const satisfies readonly GoalRequest[];

type KernelChange = (typeof CHANGES)[number];

/** The change with a key its parameters schema does not define. */
const withExtraParameter = <TChange extends KernelChange>(change: TChange) => ({
  ...change,
  parameters: { ...change.parameters, extra: 1 },
});

/** The credential of the Session whose goal the change targets. */
const selfOf = ({ parameters }: KernelChange): GoalCaller => ({
  actingSessionId: parameters.sessionId,
  actorId: `actor_${parameters.sessionId}`,
});

/** The kernel operation of one change, with its parameters, so a test runs it as `kernelCall` does. */
const kernelCase = <TInput>(
  operation: KernelOperation<GoalCaller, TInput, GoalResult>,
  parameters: TInput,
) => {
  let transactions = 0;
  const counting: KernelOperation<GoalCaller, TInput, GoalResult> = {
    ...operation,
    transact: (caller, body) =>
      Effect.suspend(() => {
        transactions += 1;
        return operation.transact(caller, body);
      }),
  };
  const call = (input: unknown, caller: GoalCaller = PERSON) =>
    kernelCall(counting, { authenticate: Effect.succeed(caller), input });
  return { call, parameters, transactions: () => transactions };
};

const kernelCaseOf = (
  operations: GoalDatabaseOperations,
  change: KernelChange,
) => {
  switch (change.method) {
    case "goal.clear":
      return kernelCase(operations.kernel["goal.clear"], change.parameters);
    case "goal.set":
      return kernelCase(operations.kernel["goal.set"], change.parameters);
    case "goal.transition":
      return kernelCase(
        operations.kernel["goal.transition"],
        change.parameters,
      );
    case "goal.update":
      return kernelCase(operations.kernel["goal.update"], change.parameters);
  }
};

const deliveryOf = (result: GoalResult) =>
  "delivery" in result ? result.delivery : result.method;

const receiptOf = (result: GoalResult) =>
  "receipt" in result ? result.receipt : result.method;

describe.each(CHANGES)("$method through the kernel", (change) => {
  it.effect(
    "writes once, replays the retry's receipt and refuses the command id for another actor",
    () =>
      Effect.gen(function* () {
        const { database, operations } = yield* setup;
        const { call, parameters, transactions } = kernelCaseOf(
          operations,
          change,
        );
        const before = snapshot(database);
        const first = yield* call(parameters);
        expect(first.method).toBe(change.method);
        expect(deliveryOf(first)).toBe("new");
        const after = snapshot(database);
        expect([after.events, after.receipts]).toEqual([
          before.events + 1,
          before.receipts + 1,
        ]);
        const retry = yield* call(parameters);
        expect(deliveryOf(retry)).toBe("duplicate");
        expect(receiptOf(retry)).toEqual(receiptOf(first));
        expect(yield* codeOf(call(parameters, PARENT))).toBe(
          "storage_conflict",
        );
        expect(snapshot(database)).toEqual(after);
        expect(transactions()).toBe(3);
      }),
  );

  it.effect(
    "refuses an extra key and a Session's own goal before any transaction, and writes nothing",
    () =>
      Effect.gen(function* () {
        const { database, operations } = yield* setup;
        const { call, parameters, transactions } = kernelCaseOf(
          operations,
          change,
        );
        const before = snapshot(database);
        const codes = yield* Effect.forEach(
          [call({ ...parameters, extra: 1 }), call(parameters, selfOf(change))],
          codeOf,
        );
        expect(codes).toEqual(["frame_invalid", "role_denied"]);
        expect(transactions()).toBe(0);
        expect(snapshot(database)).toEqual(before);
      }),
  );
});

describe.each(CHANGES)("$method on the goal request path", (change) => {
  // Each refusal answers while the test holds the writer lock; one that
  // waited for it would hang, and Vitest's timeout fails the test.
  it.effect(
    "decodes the whole request first: an extra key or a Session's own goal answers without the writer lock and writes nothing",
    () =>
      Effect.gen(function* () {
        const { database, run, semaphore } = yield* setup;
        const before = snapshot(database);
        const extraKey = { ...change, extra: true };
        const codes = yield* semaphore.withPermit(
          Effect.forEach(
            [
              run(extraKey),
              run(extraKey, SELF),
              run(withExtraParameter(change)),
              run(change, selfOf(change)),
            ],
            codeOf,
          ),
        );
        expect(codes).toEqual([
          "frame_invalid",
          "frame_invalid",
          "frame_invalid",
          "role_denied",
        ]);
        expect(snapshot(database)).toEqual(before);
      }),
  );

  it.effect("writes once through the request path and replays the retry", () =>
    Effect.gen(function* () {
      const { database, run } = yield* setup;
      const first = yield* run(change);
      const after = snapshot(database);
      const retry = yield* run(change);
      expect([deliveryOf(first), deliveryOf(retry)]).toEqual([
        "new",
        "duplicate",
      ]);
      expect(receiptOf(retry)).toEqual(receiptOf(first));
      expect(snapshot(database)).toEqual(after);
    }),
  );
});

describe("goal.set through the kernel under contention", () => {
  it.effect(
    "commits ten synchronized duplicates once and answers nine with the same receipt",
    () =>
      Effect.gen(function* () {
        const { database, operations } = yield* setup;
        const [set] = CHANGES;
        const before = snapshot(database);
        const latch = yield* Deferred.make<true>();
        const source = operations.kernel["goal.set"];
        const racing: typeof source = {
          ...source,
          authorize: (caller, input) =>
            Deferred.await(latch).pipe(
              Effect.andThen(Effect.yieldNow),
              Effect.andThen(source.authorize(caller, input)),
            ),
        };
        const fibers = yield* Effect.forEach(Array.from({ length: 10 }), () =>
          Effect.forkChild(
            kernelCall(racing, {
              authenticate: Effect.succeed(PERSON),
              input: set.parameters,
            }),
          ),
        );
        yield* Deferred.succeed(latch, true);
        const answers = yield* Fiber.joinAll(fibers);
        expect(
          answers.filter((answer) => deliveryOf(answer) === "new"),
        ).toHaveLength(1);
        expect(
          new Set(answers.map((answer) => JSON.stringify(receiptOf(answer))))
            .size,
        ).toBe(1);
        const after = snapshot(database);
        expect([after.events, after.receipts, after.versions]).toEqual([
          before.events + 1,
          before.receipts + 1,
          before.versions + 1,
        ]);
      }),
  );
});

/**
 * The seed on a database file, so a second connection can take SQLite's
 * write lock. The Node's connection waits for no lock: a command lookup
 * inside the immediate transaction then fails at once while the other
 * connection holds it, and a lookup made before the transaction would
 * still replay.
 */
const setupOnFile = Effect.gen(function* () {
  const directory = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-goal-kernel-"))),
    (path) =>
      Effect.sync(() => {
        rmSync(path, { force: true, recursive: true });
      }),
  );
  const path = join(directory, "maia.sqlite");
  const database = yield* Effect.acquireRelease(
    Effect.sync(() =>
      makeMigratedTestDatabaseFile(path, sessionTestRecordedAt),
    ),
    (opened) =>
      Effect.sync(() => {
        opened.close();
      }),
  );
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 2n,
    workspaceId: "workspace_01",
  });
  yield* TestClock.setTime(START);
  const seeded = yield* seedOn(database);
  database.exec("PRAGMA busy_timeout = 0");
  return { ...seeded, path };
});

/**
 * Runs `effect` while a second connection, which `open` gives, holds
 * SQLite's write lock. The connection closes in its own finalizer, so a
 * begin or a rollback that fails still closes it and frees the lock.
 */
const whileOtherWriterHolds = <TValue, TError>(
  open: () => DatabaseSync,
  effect: Effect.Effect<TValue, TError>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(open),
    (other) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          other.exec("BEGIN IMMEDIATE");
        }),
        () => effect,
        () =>
          Effect.sync(() => {
            other.exec("ROLLBACK");
          }),
      ),
    (other) =>
      Effect.sync(() => {
        other.close();
      }),
  );

describe.each([
  ...CHANGES,
  { method: "goal.mark" as const, parameters: markOf(1) },
])("$method looks its command up inside the write transaction", (change) => {
  it.effect(
    "answers a retry storage_failed while another connection holds the write lock, then replays the first receipt",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, path, run } = yield* setupOnFile;
          const first = yield* run(change);
          expect(deliveryOf(first)).toBe("new");
          const after = snapshot(database);
          const blocked = yield* whileOtherWriterHolds(
            () => new DatabaseSync(path),
            codeOf(run(change)),
          );
          expect(blocked).toBe("storage_failed");
          expect(snapshot(database)).toEqual(after);
          const retry = yield* run(change);
          expect(deliveryOf(retry)).toBe("duplicate");
          expect(receiptOf(retry)).toEqual(receiptOf(first));
          expect(snapshot(database)).toEqual(after);
        }),
      ),
  );
});

describe("the second writer of the lookup tests", () => {
  it.effect(
    "closes its connection and frees the write lock even when its rollback fails",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, path, run } = yield* setupOnFile;
          const before = snapshot(database);
          const opened: DatabaseSync[] = [];
          const deniedRollback = () => {
            const other = new DatabaseSync(path);
            other.setAuthorizer((action, statement) =>
              action === constants.SQLITE_TRANSACTION &&
              statement === "ROLLBACK"
                ? constants.SQLITE_DENY
                : constants.SQLITE_OK,
            );
            opened.push(other);
            return other;
          };
          const exit = yield* Effect.exit(
            whileOtherWriterHolds(deniedRollback, Effect.void),
          );
          expect(Exit.isFailure(exit)).toBe(true);
          expect(opened.map((other) => other.isOpen)).toEqual([false]);
          const [set] = CHANGES;
          expect(deliveryOf(yield* run(set))).toBe("new");
          expect(snapshot(database).receipts).toBe(before.receipts + 1);
        }),
      ),
  );
});
