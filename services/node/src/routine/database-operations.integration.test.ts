import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { kernelCall } from "../kernel/index.js";
import { onBeforeCommit } from "../storage/transaction/index.js";
import {
  makeMigratedTestDatabaseFile,
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../testing/database.js";

import type {
  RoutineCaller,
  RoutineKernelRequest,
  RoutineResult,
} from "./contract.js";
import {
  makeRoutineDatabaseOperations,
  type RoutineKernelOperation,
} from "./database-operations.js";
import { actorId, create, run } from "./testing/store-fixture.js";

/**
 * A pause, a resume and a trigger disable through the kernel: the command
 * lookup, the routine's or trigger's compare-and-set, its event and its
 * receipt share one immediate transaction under the Node's writer lock,
 * after strict decoding.
 */

/** A day after the fixture's clock, so every seeded row is older than the kernel's now. */
const START = Date.parse("2026-10-02T09:00:00.000Z");
const OPERATOR: RoutineCaller = { actorId };

/** One active routine at revision 1, and the routine operations over its database. */
const seed = Effect.gen(function* () {
  const database = makeSessionTestDatabase();
  const { routine } = create(database, "command_create");
  const semaphore = yield* Semaphore.make(1);
  const operations = makeRoutineDatabaseOperations(database, semaphore);
  return { database, operations, routineId: routine.id, semaphore };
});

const setup = Effect.andThen(TestClock.setTime(START), seed);

const transitionOf = (
  routineId: string,
  commandId = "command_pause",
  expectedRevision = "1",
) => ({ commandId, expectedRevision, routineId });

const call = <TMethod extends "routine.pause" | "routine.resume">(
  operation: RoutineKernelOperation<TMethod>,
  input: unknown,
  caller: RoutineCaller = OPERATOR,
) => kernelCall(operation, { authenticate: Effect.succeed(caller), input });

/** How the Node delivered a change: new, or a replay of its first answer. */
const deliveryOf = (result: RoutineResult) =>
  "delivery" in result ? result.delivery : undefined;

const codeOf = <TValue>(
  effect: Effect.Effect<TValue, { readonly code: string }>,
) => Effect.map(Effect.flip(effect), ({ code }) => code);

/** The request with one key its schema does not name added inside `parameters`. */
const withExtraParameter = <TRequest extends RoutineKernelRequest>(
  request: TRequest,
) => ({
  ...request,
  parameters: { ...request.parameters, extra: true },
});

const count = (database: DatabaseSync, table: string): number =>
  Number(database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n);

/** Every row a pause writes, and the routine's own row. */
const snapshot = (database: DatabaseSync) => ({
  events: count(database, "domain_events"),
  receipts: count(database, "command_receipts"),
  routine: database
    .prepare("SELECT revision, state, next_fire_at FROM routines")
    .get(),
});

describe("routine changes through the kernel", () => {
  it.effect(
    "replays a lost reply's receipt and refuses the command id for other input or another actor",
    () =>
      Effect.gen(function* () {
        const { database, operations, routineId } = yield* setup;
        const operation = operations.pauseRoutine;
        const first = yield* call(operation, transitionOf(routineId));
        if (first.method !== "routine.pause") throw new Error(first.method);
        expect(first.delivery).toBe("new");
        expect(first.routine).toMatchObject({
          revision: "2",
          state: "paused",
          updatedAt: new Date(START).toISOString(),
        });
        expect(first.routine.nextFireAt).toBeUndefined();
        const written = snapshot(database);

        const replay = yield* call(operation, transitionOf(routineId));
        expect(replay).toEqual({ ...first, delivery: "duplicate" });
        expect(
          yield* codeOf(
            call(operation, transitionOf(routineId, "command_pause", "2")),
          ),
        ).toBe("storage_conflict");
        expect(
          yield* codeOf(
            call(operation, transitionOf(routineId), {
              actorId: "actor_other",
            }),
          ),
        ).toBe("storage_conflict");
        expect(snapshot(database)).toEqual(written);
      }),
  );

  it.effect(
    "commits one of ten synchronized duplicates and replays it to the rest",
    () =>
      Effect.gen(function* () {
        const { database, operations, routineId, semaphore } = yield* setup;
        const before = count(database, "command_receipts");
        const results = yield* semaphore
          .withPermit(
            Effect.gen(function* () {
              const fibers = yield* Effect.forEach(
                Array.from({ length: 10 }),
                () =>
                  Effect.forkChild(
                    call(operations.pauseRoutine, transitionOf(routineId)),
                  ),
              );
              yield* Effect.yieldNow;
              return fibers;
            }),
          )
          .pipe(Effect.flatMap((fibers) => Fiber.joinAll(fibers)));
        expect(
          results.filter((result) => deliveryOf(result) === "new"),
        ).toHaveLength(1);
        expect(count(database, "command_receipts")).toBe(before + 1);
      }),
  );

  it.effect(
    "refuses a stale revision and a missing routine, and writes nothing",
    () =>
      Effect.gen(function* () {
        const { database, operations, routineId } = yield* setup;
        const before = snapshot(database);
        expect(
          yield* codeOf(
            call(
              operations.resumeRoutine,
              transitionOf(routineId, "command_resume"),
            ),
          ),
        ).toBe("storage_conflict");
        expect(
          yield* codeOf(
            call(
              operations.pauseRoutine,
              transitionOf(routineId, "command_stale", "7"),
            ),
          ),
        ).toBe("storage_conflict");
        expect(
          yield* codeOf(
            call(
              operations.pauseRoutine,
              transitionOf(`routine_${"0".repeat(32)}`, "command_missing"),
            ),
          ),
        ).toBe("resource_not_found");
        expect(snapshot(database)).toEqual(before);
      }),
  );

  it.effect(
    "rolls back a pause that fails before commit, and a retry then commits it",
    () =>
      Effect.gen(function* () {
        const { database, operations, routineId } = yield* setup;
        const before = snapshot(database);
        let failNext = true;
        onBeforeCommit(database, () => {
          if (!failNext) return;
          failNext = false;
          throw new Error("disk full");
        });
        expect(
          yield* codeOf(call(operations.pauseRoutine, transitionOf(routineId))),
        ).toBe("storage_failed");
        expect(snapshot(database)).toEqual(before);
        const retried = yield* call(
          operations.pauseRoutine,
          transitionOf(routineId),
        );
        expect(deliveryOf(retried)).toBe("new");
      }),
  );

  it.effect(
    "routes a pause and a resume from the request path through the kernel, and keeps the store path for the rest",
    () =>
      Effect.gen(function* () {
        const { operations, routineId } = yield* setup;
        const paused = yield* operations.executeRoutineRequest(actorId, {
          method: "routine.pause",
          parameters: transitionOf(routineId),
        });
        const resumed = yield* operations.executeRoutineRequest(actorId, {
          method: "routine.resume",
          parameters: transitionOf(routineId, "command_resume", "2"),
        });
        const shown = yield* operations.executeRoutineRequest(actorId, {
          method: "routine.show",
          parameters: { routineId },
        });
        expect([paused.method, resumed.method]).toEqual([
          "routine.pause",
          "routine.resume",
        ]);
        if (shown.method !== "routine.show") throw new Error(shown.method);
        expect(shown.routine).toMatchObject({ revision: "3", state: "active" });
      }),
  );
});

/** A signing secret built from plainly fake parts, inside the protocol's bounds. */
const FAKE_SIGNING_SECRET = [
  "fake",
  "signing",
  "secret",
  "for",
  "tests",
  "only",
].join("-");

/** One kernel change: what it needs seeded, its request for a command id, and the time its row last moved. */
type KernelCase = {
  readonly method: RoutineKernelRequest["method"];
  readonly prepare: (
    database: DatabaseSync,
  ) => (commandId: string) => RoutineKernelRequest;
  readonly updatedAt: (result: RoutineResult) => string;
};

const routineUpdatedAt = (result: RoutineResult): string => {
  if (result.method !== "routine.pause" && result.method !== "routine.resume")
    throw new Error(result.method);
  return result.routine.updatedAt;
};

/** An active routine with one active trigger at revision 1. */
const seedTrigger = (database: DatabaseSync): string => {
  const { routine } = create(database, "command_create_trigger");
  const previewed = run(database, {
    method: "routine.trigger.create.preview",
    parameters: {
      commandId: "command_trigger",
      filters: [{ equals: "opened", path: "action" }],
      ratePerMinute: 6,
      routineId: routine.id,
    },
  });
  if (previewed.method !== "routine.trigger.create.preview")
    throw new Error(previewed.method);
  const created = run(database, {
    method: "routine.trigger.create.confirm",
    parameters: {
      commandId: previewed.commandId,
      filters: previewed.filters,
      inputDigest: previewed.inputDigest,
      proof: previewed.proof,
      ratePerMinute: previewed.ratePerMinute,
      routineId: previewed.routineId,
      signingSecret: FAKE_SIGNING_SECRET,
    },
  });
  if (created.method !== "routine.trigger.create.confirm")
    throw new Error(created.method);
  return created.trigger.id;
};

type ConfirmMethod = "routine.disable.confirm" | "routine.run.confirm";
type ConfirmationRequest = Extract<
  RoutineKernelRequest,
  { readonly method: ConfirmMethod }
>;

/** The confirmation of a disable or run preview `previewed` issued, for `commandId`. */
const confirmationOf = (
  method: ConfirmMethod,
  previewed: RoutineResult,
  commandId: string,
): ConfirmationRequest => {
  if (
    previewed.method !== "routine.disable.preview" &&
    previewed.method !== "routine.run.preview"
  )
    throw new Error(previewed.method);
  const { expectedRevision, inputDigest, proof, routineId } = previewed;
  return {
    method,
    parameters: { commandId, expectedRevision, inputDigest, proof, routineId },
  };
};

/**
 * Previews `method`'s change of one active routine at START, once per
 * command id, and confirms it; an empty command id reuses another's proof.
 */
const confirming =
  (method: ConfirmMethod) =>
  (database: DatabaseSync): ((commandId: string) => ConfirmationRequest) => {
    const { routine } = create(database, `command_create_${method}`);
    const previewMethod =
      method === "routine.run.confirm"
        ? "routine.run.preview"
        : "routine.disable.preview";
    const issued = new Map<string, RoutineResult>();
    const previewOf = (commandId: string) => {
      const known = issued.get(commandId);
      if (known !== undefined) return known;
      const previewed = run(
        database,
        {
          method: previewMethod,
          parameters: transitionOf(routine.id, commandId),
        },
        new Date(START).toISOString(),
      );
      issued.set(commandId, previewed);
      return previewed;
    };
    return (commandId) =>
      confirmationOf(
        method,
        previewOf(commandId === "" ? "command_malformed" : commandId),
        commandId,
      );
  };

const KERNEL_CASES: readonly KernelCase[] = [
  {
    method: "routine.disable.confirm",
    prepare: confirming("routine.disable.confirm"),
    updatedAt: (result) => {
      if (result.method !== "routine.disable.confirm")
        throw new Error(result.method);
      return result.routine.updatedAt;
    },
  },
  {
    method: "routine.run.confirm",
    prepare: confirming("routine.run.confirm"),
    updatedAt: (result) => {
      if (result.method !== "routine.run.confirm")
        throw new Error(result.method);
      return result.fire.recordedAt;
    },
  },
  {
    method: "routine.pause",
    prepare: (database) => {
      const { routine } = create(database, "command_create_pause");
      return (commandId) => ({
        method: "routine.pause",
        parameters: transitionOf(routine.id, commandId),
      });
    },
    updatedAt: routineUpdatedAt,
  },
  {
    method: "routine.resume",
    prepare: (database) => {
      const { routine } = create(database, "command_create_resume", {
        paused: true,
      });
      return (commandId) => ({
        method: "routine.resume",
        parameters: transitionOf(routine.id, commandId),
      });
    },
    updatedAt: routineUpdatedAt,
  },
  {
    method: "routine.trigger.disable",
    prepare: (database) => {
      const triggerId = seedTrigger(database);
      return (commandId) => ({
        method: "routine.trigger.disable",
        parameters: { commandId, expectedRevision: "1", triggerId },
      });
    },
    updatedAt: (result) => {
      if (result.method !== "routine.trigger.disable")
        throw new Error(result.method);
      return result.trigger.updatedAt;
    },
  },
];

type ReceiptStatement = {
  readonly kind: "lookup" | "spend" | "write";
  /** The order of the immediate transaction open at its preparation; absent outside one. */
  readonly transaction?: number;
};

/**
 * The connection as the operations see it, with the receipt statements it
 * prepares and the immediate transaction open at each.
 */
const traced = (database: DatabaseSync) => {
  let opened = 0;
  const statements: ReceiptStatement[] = [];
  const record = (kind: ReceiptStatement["kind"]) => {
    statements.push(
      database.isTransaction ? { kind, transaction: opened } : { kind },
    );
  };
  const connection = new Proxy(database, {
    get: (target, key) => {
      if (key === "exec")
        return (sql: string) => {
          if (sql.startsWith("BEGIN IMMEDIATE")) opened += 1;
          target.exec(sql);
        };
      if (key === "prepare")
        return (sql: string) => {
          if (sql.includes("FROM command_receipts WHERE command_id"))
            record("lookup");
          if (sql.includes("INSERT INTO command_receipts")) record("write");
          if (sql.includes("DELETE FROM routine_previews WHERE proof_digest"))
            record("spend");
          return target.prepare(sql);
        };
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      const bound: unknown = value.bind(target);
      return bound;
    },
  });
  return { connection, statements };
};

/** A migrated database file with the session test Workspace, closed and removed with the test's scope. */
const databaseFile = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-routine-kernel-"))),
    (path) =>
      Effect.sync(() => {
        rmSync(path, { force: true, recursive: true });
      }),
  );
  const path = join(root, "node.sqlite");
  const database = yield* Effect.acquireRelease(
    Effect.sync(() =>
      makeMigratedTestDatabaseFile(path, sessionTestRecordedAt),
    ),
    (opened) =>
      Effect.sync(() => {
        if (opened.isOpen) opened.close();
      }),
  );
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 2n,
    workspaceId: "workspace_01",
  });
  return { database, path };
});

/** A second connection to `path` that holds SQLite's write lock until the scope closes. */
const competingWriter = (path: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const other = new DatabaseSync(path);
      other.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
      return other;
    }),
    (other) =>
      Effect.sync(() => {
        if (other.isTransaction) other.exec("ROLLBACK");
        other.close();
      }),
  );

/** Every row a change writes. */
const written = (database: DatabaseSync) => ({
  events: count(database, "domain_events"),
  receipts: count(database, "command_receipts"),
});

describe.each(KERNEL_CASES)("$method through the kernel", (testCase) => {
  it.effect(
    "looks the command up inside the transaction that writes its receipt, and replays inside one",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const database = makeSessionTestDatabase();
        const requestOf = testCase.prepare(database);
        const { connection, statements } = traced(database);
        const operations = makeRoutineDatabaseOperations(
          connection,
          yield* Semaphore.make(1),
        );
        const first = yield* operations.executeRoutineRequest(
          actorId,
          requestOf("command_kernel"),
        );
        expect(deliveryOf(first)).toBe("new");
        const [lookup, ...rest] = statements;
        expect(lookup).toEqual({ kind: "lookup", transaction: 1 });
        expect(rest.filter(({ kind }) => kind === "write")).toEqual([
          { kind: "write", transaction: 1 },
        ]);
        expect(rest.filter(({ kind }) => kind === "spend")).toEqual(
          testCase.method.endsWith(".confirm")
            ? [{ kind: "spend", transaction: 1 }]
            : [],
        );

        statements.length = 0;
        const replay = yield* operations.executeRoutineRequest(
          actorId,
          requestOf("command_kernel"),
        );
        expect(replay).toEqual({ ...first, delivery: "duplicate" });
        expect(statements).toEqual([{ kind: "lookup", transaction: 2 }]);
      }),
  );

  it.effect(
    "answers a replay storage_failed while another connection holds the write lock, then its first answer",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const { database, path } = yield* databaseFile;
        const requestOf = testCase.prepare(database);
        const operations = makeRoutineDatabaseOperations(
          database,
          yield* Semaphore.make(1),
        );
        const request = requestOf("command_kernel");
        const first = yield* operations.executeRoutineRequest(actorId, request);
        const after = written(database);
        const held = yield* Effect.scoped(
          Effect.andThen(
            competingWriter(path),
            codeOf(operations.executeRoutineRequest(actorId, request)),
          ),
        );
        expect(held).toBe("storage_failed");
        const replay = yield* operations.executeRoutineRequest(
          actorId,
          request,
        );
        expect(replay).toEqual({ ...first, delivery: "duplicate" });
        expect(written(database)).toEqual(after);
      }),
  );

  it.effect("waits for the writer lock before it reads the clock", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const database = makeSessionTestDatabase();
      const requestOf = testCase.prepare(database);
      const semaphore = yield* Semaphore.make(1);
      const operations = makeRoutineDatabaseOperations(database, semaphore);
      const release = yield* Deferred.make<boolean>();
      const holder = yield* Effect.forkChild(
        semaphore.withPermit(Deferred.await(release)),
      );
      yield* Effect.yieldNow;
      const change = yield* Effect.forkChild(
        operations.executeRoutineRequest(actorId, requestOf("command_kernel")),
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust("1 minute");
      yield* Deferred.succeed(release, true);
      yield* Fiber.join(holder);
      const result = yield* Fiber.join(change);
      expect(testCase.updatedAt(result)).toBe(
        new Date(START + 60_000).toISOString(),
      );
    }),
  );

  it.effect(
    "refuses an extra top-level key, an extra key inside parameters or a malformed request before the writer lock, with no write",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const database = makeSessionTestDatabase();
        const requestOf = testCase.prepare(database);
        const semaphore = yield* Semaphore.make(1);
        const operations = makeRoutineDatabaseOperations(database, semaphore);
        const before = written(database);
        const valid = requestOf("command_kernel");
        const extra = { ...valid, extra: true };
        const malformed = requestOf("");
        const requests = [extra, withExtraParameter(valid), malformed];
        const release = yield* Deferred.make<boolean>();
        yield* Effect.forkChild(semaphore.withPermit(Deferred.await(release)));
        yield* Effect.yieldNow;
        const refusals = yield* Effect.forEach(requests, (request) =>
          Effect.forkChild(
            codeOf(operations.executeRoutineRequest(actorId, request)),
          ),
        );
        yield* Effect.yieldNow;
        const exits = refusals.map((fiber) => fiber.pollUnsafe());
        yield* Deferred.succeed(release, true);
        expect(exits.map((exit) => exit?._tag)).toEqual(
          requests.map(() => "Success"),
        );
        expect(yield* Fiber.joinAll(refusals)).toEqual(
          requests.map(() => "frame_invalid"),
        );
        expect(written(database)).toEqual(before);
      }),
  );
});

/** Every row a confirmation writes or spends, and the routine's own row. */
const confirmSnapshot = (database: DatabaseSync) => ({
  ...snapshot(database),
  fires: count(database, "routine_fires"),
  previews: count(database, "routine_previews"),
});

describe.each(["routine.disable.confirm", "routine.run.confirm"] as const)(
  "%s spends its proof inside the kernel's transaction",
  (method) => {
    /** One active routine, its operations, and a confirmation of `method` previewed at START per command id. */
    const confirmSetup = Effect.gen(function* () {
      yield* TestClock.setTime(START);
      const database = makeSessionTestDatabase();
      const requestOf = confirming(method)(database);
      const operations = makeRoutineDatabaseOperations(
        database,
        yield* Semaphore.make(1),
      );
      const execute = (request: RoutineKernelRequest, actor = actorId) =>
        operations.executeRoutineRequest(actor, request);
      return { database, execute, requestOf };
    });

    it.effect(
      "replays the first receipt to a retry after a lost reply, though the proof is spent",
      () =>
        Effect.gen(function* () {
          const { database, execute, requestOf } = yield* confirmSetup;
          const request = requestOf("command_confirm");
          const first = yield* execute(request);
          expect(deliveryOf(first)).toBe("new");
          const after = confirmSnapshot(database);
          const retried = yield* execute(request);
          expect(retried).toEqual({ ...first, delivery: "duplicate" });
          expect(yield* codeOf(execute(request, "actor_other"))).toBe(
            "storage_conflict",
          );
          expect(confirmSnapshot(database)).toEqual(after);
        }),
    );

    it.effect("refuses a proof another command spent, and writes nothing", () =>
      Effect.gen(function* () {
        const { database, execute, requestOf } = yield* confirmSetup;
        const spent = requestOf("command_confirm");
        yield* execute(spent);
        const after = confirmSnapshot(database);
        const reused = {
          ...spent,
          parameters: { ...spent.parameters, commandId: "command_other" },
        };
        expect(yield* codeOf(execute(reused))).toBe("storage_conflict");
        expect(confirmSnapshot(database)).toEqual(after);
      }),
    );

    it.effect(
      "refuses an expired proof and one for another revision, writes nothing and keeps the proof",
      () =>
        Effect.gen(function* () {
          const { database, execute, requestOf } = yield* confirmSetup;
          const request = requestOf("command_confirm");
          const before = confirmSnapshot(database);
          const otherRevision = {
            ...request,
            parameters: { ...request.parameters, expectedRevision: "2" },
          };
          expect(yield* codeOf(execute(otherRevision))).toBe(
            "storage_conflict",
          );
          expect(confirmSnapshot(database)).toEqual(before);
          yield* TestClock.adjust("2 minutes");
          expect(yield* codeOf(execute(request))).toBe("storage_conflict");
          expect(confirmSnapshot(database)).toEqual(before);
        }),
    );

    it.effect(
      "rolls the spent proof back with the change, event and receipt when a later step fails, and a retry then commits",
      () =>
        Effect.gen(function* () {
          const { database, execute, requestOf } = yield* confirmSetup;
          const request = requestOf("command_confirm");
          const before = confirmSnapshot(database);
          let failNext = true;
          onBeforeCommit(database, () => {
            if (!failNext) return;
            failNext = false;
            throw new Error("disk full");
          });
          expect(yield* codeOf(execute(request))).toBe("storage_failed");
          expect(confirmSnapshot(database)).toEqual(before);
          const retried = yield* execute(request);
          expect(deliveryOf(retried)).toBe("new");
          expect(confirmSnapshot(database).previews).toBe(before.previews - 1);
        }),
    );
  },
);
