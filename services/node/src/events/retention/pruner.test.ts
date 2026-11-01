import { it } from "@effect/vitest";
import { Effect, Fiber, Logger } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import type { EventRetention } from "./limits.js";
import {
  type EventPrunerStore,
  type PruneBatch,
  runEventPruner,
  startEventPruner,
} from "./pruner.js";

const within: EventRetention = { excessBytes: 0, oldestAgeMs: 0 };
const over: EventRetention = { excessBytes: 1, oldestAgeMs: 0 };
const nothing: PruneBatch = {
  checkpointFailed: false,
  deleted: 0,
  more: false,
};

type Script = {
  /** Answers each prune call in turn; the last answer repeats. */
  readonly batches: readonly ("fail" | PruneBatch)[];
  /** Answers each end-of-run checkpoint: true is complete. */
  readonly checkpoints: readonly ("fail" | boolean)[];
  /** The retention state after each run; the last answer repeats. */
  readonly retention: readonly EventRetention[];
};

const last = <T>(items: readonly T[], index: number): T =>
  items[Math.min(index, items.length - 1)] as T;

/** A store that records what the pruner did, in order, with the rows it deleted. */
const scriptedStore = (script: Script) => {
  const state = {
    batches: 0,
    checkpoints: 0,
    deleted: 0,
    events: [] as string[],
    recorded: [] as boolean[],
    retention: 0,
  };
  const store: EventPrunerStore = {
    checkpointEventJournal: () =>
      Effect.sync(() => {
        state.events.push("checkpoint");
        const complete = last(script.checkpoints, state.checkpoints);
        state.checkpoints += 1;
        if (complete === "fail") {
          return Effect.fail(
            makeNodeRuntimeError("storage_failed", "Injected."),
          );
        }
        return Effect.succeed(complete);
      }).pipe(Effect.flatten),
    pruneEventJournalBatch: () =>
      Effect.suspend(() => {
        state.events.push("batch");
        const answer = last(script.batches, state.batches);
        state.batches += 1;
        if (answer === "fail") {
          return Effect.fail(
            makeNodeRuntimeError("storage_failed", "Injected."),
          );
        }
        state.deleted += answer.deleted;
        return Effect.succeed(answer);
      }),
    readEventRetention: () =>
      Effect.sync(() => {
        const answer = last(script.retention, state.retention);
        state.retention += 1;
        return answer;
      }),
    recordEventCheckpoint: (blocked) =>
      Effect.sync(() => {
        state.recorded.push(blocked);
      }),
  };
  return { state, store };
};

const idle: Script = {
  batches: [nothing],
  checkpoints: [true],
  retention: [within],
};

describe("the event pruner", () => {
  it.effect("builds nothing while the gate is off", () =>
    Effect.gen(function* () {
      const { state, store } = scriptedStore(idle);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* startEventPruner(store);
          yield* TestClock.adjust("1 hour");
        }),
      );
      expect(state.events).toEqual([]);
    }),
  );

  it.effect("runs every 60 seconds while within the limits", () =>
    Effect.gen(function* () {
      const { state, store } = scriptedStore(idle);
      const fiber = yield* Effect.forkChild(runEventPruner(store));
      yield* TestClock.adjust("59 seconds");
      expect(state.batches).toBe(0);
      yield* TestClock.adjust("1 second");
      expect(state.batches).toBe(1);
      yield* TestClock.adjust("59 seconds");
      expect(state.batches).toBe(1);
      yield* TestClock.adjust("1 second");
      expect(state.batches).toBe(2);
      // No row went and no reader blocked a checkpoint, so no TRUNCATE attempt runs.
      expect(state.checkpoints).toBe(0);
      yield* Fiber.interrupt(fiber);
    }),
  );

  it.effect("runs every 10 seconds while over a limit", () =>
    Effect.gen(function* () {
      const { state, store } = scriptedStore({
        batches: [nothing],
        checkpoints: [true],
        retention: [over],
      });
      const fiber = yield* Effect.forkChild(runEventPruner(store));
      yield* TestClock.adjust("60 seconds");
      expect(state.batches).toBe(1);
      yield* TestClock.adjust("9 seconds");
      expect(state.batches).toBe(1);
      yield* TestClock.adjust("1 second");
      expect(state.batches).toBe(2);
      yield* TestClock.adjust("10 seconds");
      expect(state.batches).toBe(3);
      yield* Fiber.interrupt(fiber);
    }),
  );

  it.effect("stops a run at the 5 second budget, counted in rows deleted", () =>
    Effect.gen(function* () {
      const full: PruneBatch = {
        checkpointFailed: false,
        deleted: 1000,
        more: true,
      };
      const { state, store } = scriptedStore({
        batches: [full],
        checkpoints: [true],
        retention: [within],
      });
      const fiber = yield* Effect.forkChild(runEventPruner(store));
      yield* TestClock.adjust("60 seconds");
      // The first batch ran at once and yielded 50 ms; 99 more fit before the 5 s budget ends.
      yield* TestClock.adjust("4950 millis");
      expect(state.deleted).toBe(100_000);
      // Time passing inside the same run deletes nothing more.
      yield* TestClock.adjust("4 seconds");
      expect(state.deleted).toBe(100_000);
      expect(state.checkpoints).toBe(1);
      expect(state.recorded).toEqual([false]);
      yield* Fiber.interrupt(fiber);
    }),
  );

  it.effect("retries a failing run every 10 seconds, never sooner", () =>
    Effect.gen(function* () {
      const { state, store } = scriptedStore({
        batches: ["fail"],
        checkpoints: [true],
        retention: [within],
      });
      const fiber = yield* Effect.forkChild(runEventPruner(store));
      yield* TestClock.adjust("60 seconds");
      expect(state.batches).toBe(1);
      yield* TestClock.adjust("9 seconds");
      expect(state.batches).toBe(1);
      yield* TestClock.adjust("1 second");
      expect(state.batches).toBe(2);
      yield* TestClock.adjust("20 seconds");
      expect(state.batches).toBe(4);
      yield* Fiber.interrupt(fiber);
    }),
  );

  it.effect("keeps the delete when the checkpoint after it fails", () =>
    Effect.gen(function* () {
      const { state, store } = scriptedStore({
        batches: [{ checkpointFailed: true, deleted: 7, more: false }, nothing],
        checkpoints: [true],
        retention: [within],
      });
      const fiber = yield* Effect.forkChild(runEventPruner(store));
      yield* TestClock.adjust("60 seconds");
      expect(state.deleted).toBe(7);
      // The run went on to its end-of-run checkpoint, and the fiber is alive.
      expect(state.checkpoints).toBe(1);
      yield* TestClock.adjust("60 seconds");
      expect(state.batches).toBe(2);
      yield* Fiber.interrupt(fiber);
    }),
  );

  it.effect("retries a blocked checkpoint once after the limits hold", () =>
    Effect.gen(function* () {
      const { state, store } = scriptedStore({
        batches: [
          { checkpointFailed: false, deleted: 1, more: false },
          nothing,
        ],
        checkpoints: [false, false, true],
        retention: [within],
      });
      const fiber = yield* Effect.forkChild(runEventPruner(store));
      yield* TestClock.adjust("60 seconds");
      expect(state.recorded).toEqual([true]);
      yield* TestClock.adjust("9 seconds");
      expect(state.checkpoints).toBe(1);
      // The one 10 second retry, still blocked.
      yield* TestClock.adjust("1 second");
      expect(state.checkpoints).toBe(2);
      expect(state.recorded).toEqual([true, true]);
      // Back to 60 seconds: no second quick retry.
      yield* TestClock.adjust("59 seconds");
      expect(state.checkpoints).toBe(2);
      yield* TestClock.adjust("1 second");
      expect(state.checkpoints).toBe(3);
      expect(state.recorded).toEqual([true, true, false]);
      // Once clear, runs stop checkpointing.
      yield* TestClock.adjust("120 seconds");
      expect(state.checkpoints).toBe(3);
      yield* Fiber.interrupt(fiber);
    }),
  );

  it.effect("makes the final checkpoint on the retry after a failed run", () =>
    Effect.gen(function* () {
      const deletes: PruneBatch = {
        checkpointFailed: false,
        deleted: 5,
        more: false,
      };
      const { state, store } = scriptedStore({
        batches: [deletes, nothing],
        checkpoints: ["fail", true],
        retention: [within],
      });
      const fiber = yield* Effect.forkChild(runEventPruner(store));
      yield* TestClock.adjust("60 seconds");
      // The rows went and the final checkpoint failed, so the status reads blocked.
      expect(state.deleted).toBe(5);
      expect(state.recorded).toEqual([true]);
      yield* TestClock.adjust("9 seconds");
      expect(state.checkpoints).toBe(1);
      // The retry deletes nothing and still makes the checkpoint.
      yield* TestClock.adjust("1 second");
      expect(state.checkpoints).toBe(2);
      expect(state.recorded).toEqual([true, false]);
      yield* Fiber.interrupt(fiber);
    }),
  );

  it.effect(
    "warns when a run, its checkpoint included, outlasts the budget",
    () =>
      Effect.gen(function* () {
        const warnings: string[] = [];
        const logger = Logger.make(({ message }) => {
          warnings.push(String(message));
        });
        const full: PruneBatch = {
          checkpointFailed: false,
          deleted: 1000,
          more: true,
        };
        const { store } = scriptedStore({
          batches: [full],
          checkpoints: [true],
          retention: [within],
        });
        const slow: EventPrunerStore = {
          ...store,
          checkpointEventJournal: () =>
            Effect.sleep("1 second").pipe(
              Effect.flatMap(() => store.checkpointEventJournal()),
            ),
        };
        const fiber = yield* Effect.forkChild(
          runEventPruner(slow).pipe(Effect.provide(Logger.layer([logger]))),
        );
        yield* TestClock.adjust("60 seconds");
        yield* TestClock.adjust("5 seconds");
        expect(warnings).toEqual([]);
        yield* TestClock.adjust("1 second");
        expect(warnings.join(",")).toContain("event_journal_prune_overran");
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect("logs a defect before it retries", () =>
    Effect.gen(function* () {
      const warnings: string[] = [];
      const logger = Logger.make(({ message }) => {
        warnings.push(String(message));
      });
      const { store } = scriptedStore(idle);
      const broken: EventPrunerStore = {
        ...store,
        pruneEventJournalBatch: () => Effect.die(new Error("Injected.")),
      };
      const fiber = yield* Effect.forkChild(
        runEventPruner(broken).pipe(Effect.provide(Logger.layer([logger]))),
      );
      yield* TestClock.adjust("60 seconds");
      expect(warnings.join(",")).toContain("event_journal_prune_failed");
      yield* TestClock.adjust("10 seconds");
      expect(warnings.length).toBe(2);
      yield* Fiber.interrupt(fiber);
    }),
  );

  it.effect("waits for the batch in progress when its scope closes", () =>
    Effect.gen(function* () {
      const log: string[] = [];
      const { store } = scriptedStore(idle);
      // SQLite calls ignore interruption, so the batch runs to its end.
      const slow: EventPrunerStore = {
        ...store,
        pruneEventJournalBatch: () =>
          Effect.uninterruptible(
            Effect.sleep("5 seconds").pipe(
              Effect.map(() => {
                log.push("batch finished");
                return nothing;
              }),
            ),
          ),
      };
      const closing = yield* Effect.forkChild(
        Effect.scoped(
          Effect.forkScoped(runEventPruner(slow)).pipe(
            Effect.flatMap(() => Effect.sleep("61 seconds")),
          ),
        ).pipe(
          Effect.map(() => {
            log.push("scope closed");
          }),
        ),
      );
      yield* TestClock.adjust("61 seconds");
      expect(log).toEqual([]);
      yield* TestClock.adjust("5 seconds");
      yield* Fiber.join(closing);
      expect(log).toEqual(["batch finished", "scope closed"]);
    }),
  );

  it.effect("does no work after its scope closes during a yield", () =>
    Effect.gen(function* () {
      const full: PruneBatch = {
        checkpointFailed: false,
        deleted: 1000,
        more: true,
      };
      const { state, store } = scriptedStore({
        batches: [full],
        checkpoints: [true],
        retention: [over],
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.forkScoped(runEventPruner(store));
          yield* TestClock.adjust("60 seconds");
          yield* TestClock.adjust("100 millis");
        }),
      );
      const seen = [...state.events];
      expect(state.batches).toBeGreaterThan(0);
      yield* TestClock.adjust("1 hour");
      expect(state.events).toEqual(seen);
    }),
  );
});
