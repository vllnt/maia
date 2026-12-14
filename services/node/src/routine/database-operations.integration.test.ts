import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { kernelCall } from "../kernel/index.js";
import { onBeforeCommit } from "../storage/transaction/index.js";
import { makeSessionTestDatabase } from "../testing/database.js";

import type {
  RoutineCaller,
  RoutineRequest,
  RoutineResult,
} from "./contract.js";
import {
  makeRoutineDatabaseOperations,
  type RoutineKernelOperation,
} from "./database-operations.js";
import { actorId, create } from "./testing/store-fixture.js";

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

/** A pause operation with a count of the transactions it opened. */
const counted = (source: RoutineKernelOperation<"routine.pause">) => {
  let transactions = 0;
  const operation: RoutineKernelOperation<"routine.pause"> = {
    ...source,
    transact: (caller, body) =>
      Effect.suspend(() => {
        transactions += 1;
        return source.transact(caller, body);
      }),
  };
  return { operation, transactions: () => transactions };
};

describe("routine changes through the kernel", () => {
  it.effect(
    "replays a lost reply's receipt and refuses the command id for other input or another actor",
    () =>
      Effect.gen(function* () {
        const { database, operations, routineId } = yield* setup;
        const { operation, transactions } = counted(operations.pauseRoutine);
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
        expect(transactions()).toBe(2);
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
    "refuses a malformed request or an extra key before the writer lock, with no write",
    () =>
      Effect.gen(function* () {
        const { database, operations, routineId, semaphore } = yield* setup;
        const before = snapshot(database);
        const malformed: RoutineRequest = {
          method: "routine.pause",
          parameters: transitionOf("not a routine id"),
        };
        const extra = {
          extra: true,
          method: "routine.pause" as const,
          parameters: transitionOf(routineId),
        };
        const codes = yield* semaphore.withPermit(
          Effect.forEach([malformed, extra], (request) =>
            codeOf(operations.executeRoutineRequest(actorId, request)),
          ),
        );
        expect(codes).toEqual(["frame_invalid", "frame_invalid"]);
        expect(
          yield* codeOf(
            call(operations.pauseRoutine, {
              ...transitionOf(routineId),
              extra: true,
            }),
          ),
        ).toBe("frame_invalid");
        expect(snapshot(database)).toEqual(before);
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

  it.effect("waits for the writer lock before it reads the clock", () =>
    Effect.gen(function* () {
      const { operations, routineId, semaphore } = yield* setup;
      const held = yield* Deferred.make<boolean>();
      const holder = yield* Effect.forkChild(
        semaphore.withPermit(Deferred.await(held)),
      );
      yield* Effect.yieldNow;
      const pause = yield* Effect.forkChild(
        call(operations.pauseRoutine, transitionOf(routineId)),
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust("1 minute");
      yield* Deferred.succeed(held, true);
      yield* Fiber.join(holder);
      const result = yield* Fiber.join(pause);
      if (result.method !== "routine.pause") throw new Error(result.method);
      expect(result.routine.updatedAt).toBe(
        new Date(START + 60_000).toISOString(),
      );
    }),
  );
});
