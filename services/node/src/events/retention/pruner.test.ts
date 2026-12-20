import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Fiber, Logger, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../settings/index.js";
import {
  makeEventJournalDatabaseOperations,
  makeEventJournalStatus,
} from "../../storage/database/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import { appendEvent } from "../index.js";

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
  bySize: false,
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
    cutoffs: [] as number[],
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
    pruneEventJournalBatch: (input) =>
      Effect.suspend(() => {
        state.cutoffs.push(input.cutoffMs);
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

/** The count of batches that carry a real cutoff, which expire rows by age. */
const aged = (cutoffs: readonly number[]) =>
  cutoffs.filter((cutoff) => cutoff > 0).length;

describe("the event pruner", () => {
  it.effect("builds nothing while the Node keeps its events, the default", () =>
    Effect.gen(function* () {
      const { state, store } = scriptedStore(idle);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* startEventPruner(store);
          yield* TestClock.adjust("1 hour");
        }),
      );
      expect(defaultNodeSettings.eventRetention).toBe("keep");
      expect(state.batches).toBe(0);
    }),
  );

  it.effect("runs once the Node opts in to pruning", () =>
    Effect.gen(function* () {
      const { state, store } = scriptedStore(idle);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* startEventPruner(store).pipe(
            Effect.provideService(CurrentNodeSettings, {
              ...defaultNodeSettings,
              eventRetention: "prune",
            }),
          );
          yield* TestClock.adjust("60 seconds");
          expect(state.batches).toBe(1);
        }),
      );
    }),
  );

  it.effect("runs in the Node scope and stops with it", () =>
    Effect.gen(function* () {
      const { state, store } = scriptedStore(idle);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.forkScoped(runEventPruner(store));
          yield* TestClock.adjust("60 seconds");
          expect(state.batches).toBe(1);
        }),
      );
      yield* TestClock.adjust("1 hour");
      expect(state.batches).toBe(1);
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
        bySize: true,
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
        batches: [
          { bySize: false, checkpointFailed: true, deleted: 7, more: false },
          nothing,
        ],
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
          { bySize: false, checkpointFailed: false, deleted: 1, more: false },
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
        bySize: false,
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
          bySize: true,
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
        bySize: true,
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

  it.effect(
    "deletes expired rows at one batch per run, however many remain",
    () =>
      Effect.gen(function* () {
        const expired: PruneBatch = {
          bySize: false,
          checkpointFailed: false,
          deleted: 1000,
          more: true,
        };
        const { state, store } = scriptedStore({
          batches: [expired],
          checkpoints: [true],
          // Rows far past the age limit speed nothing up.
          retention: [{ excessBytes: 0, oldestAgeMs: 10 ** 12 }],
        });
        const fiber = yield* Effect.forkChild(runEventPruner(store));
        yield* TestClock.adjust("60 seconds");
        expect(state.batches).toBe(1);
        expect(state.deleted).toBe(1000);
        yield* TestClock.adjust("59 seconds");
        expect(state.batches).toBe(1);
        yield* TestClock.adjust("1 second");
        expect(state.batches).toBe(2);
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect(
    "deletes at most one age batch a minute through blocked and failed retries",
    () =>
      Effect.gen(function* () {
        const deleting: PruneBatch = {
          bySize: false,
          checkpointFailed: false,
          deleted: 1,
          more: true,
        };
        // A pinned reader blocks every checkpoint, so each run retries in 10 s.
        yield* TestClock.setTime(Date.now());
        const pinned = scriptedStore({
          batches: [deleting],
          checkpoints: [false],
          retention: [within],
        });
        const failing = scriptedStore({
          batches: ["fail"],
          checkpoints: [true],
          retention: [within],
        });
        const [first, second] = yield* Effect.all([
          Effect.forkChild(runEventPruner(pinned.store)),
          Effect.forkChild(runEventPruner(failing.store)),
        ]);
        yield* TestClock.adjust("5 minutes");
        // Age batches carry a real cutoff; retry runs carry 0 and expire nothing.
        expect(aged(pinned.state.cutoffs)).toBeLessThanOrEqual(5);
        // The scheduled run ages once; the 10 s retry after it deletes nothing by age.
        expect(pinned.state.cutoffs.slice(0, 2).map((c) => c > 0)).toEqual([
          true,
          false,
        ]);
        expect(aged(failing.state.cutoffs)).toBeLessThanOrEqual(1);
        expect(failing.state.batches).toBeGreaterThan(20);
        yield* Fiber.interrupt(first);
        yield* Fiber.interrupt(second);
      }),
  );

  it.effect(
    "still warns about a failed checkpoint when a later batch errors",
    () =>
      Effect.gen(function* () {
        const warnings: string[] = [];
        const logger = Logger.make(({ message }) => {
          warnings.push(String(message));
        });
        const failing: PruneBatch = {
          bySize: true,
          checkpointFailed: true,
          deleted: 10,
          more: true,
        };
        const { store } = scriptedStore({
          batches: [failing, "fail"],
          checkpoints: [true],
          retention: [within],
        });
        const fiber = yield* Effect.forkChild(
          runEventPruner(store).pipe(Effect.provide(Logger.layer([logger]))),
        );
        yield* TestClock.adjust("61 seconds");
        expect(
          warnings.filter((line) => line.includes("checkpoint_failed")),
        ).toHaveLength(1);
        yield* Fiber.interrupt(fiber);
      }),
  );

  it.effect("warns once per run when batches fail their checkpoint", () =>
    Effect.gen(function* () {
      const warnings: string[] = [];
      const logger = Logger.make(({ message }) => {
        warnings.push(String(message));
      });
      const failing: PruneBatch = {
        bySize: true,
        checkpointFailed: true,
        deleted: 10,
        more: true,
      };
      const last: PruneBatch = { ...failing, more: false };
      const { store } = scriptedStore({
        batches: [failing, failing, last],
        checkpoints: [true],
        retention: [within],
      });
      const fiber = yield* Effect.forkChild(
        runEventPruner(store).pipe(Effect.provide(Logger.layer([logger]))),
      );
      yield* TestClock.adjust("61 seconds");
      expect(
        warnings.filter((line) => line.includes("checkpoint_failed")),
      ).toHaveLength(1);
      yield* Fiber.interrupt(fiber);
    }),
  );
});

const DAY_MS = 24 * 60 * 60 * 1000;

/** A real file database holding rows 30 days old, and the Node's writer permit that guards it. */
const realJournal = Effect.acquireRelease(
  Effect.gen(function* () {
    const directory = mkdtempSync(join(tmpdir(), "maia-pruner-"));
    const database = new DatabaseSync(join(directory, "node.sqlite"));
    configureDatabase(database);
    applyMigrations(database, LATEST_SCHEMA_VERSION, new Date().toISOString());
    const old = new Date(Date.now() - 30 * DAY_MS).toISOString();
    inImmediateTransaction(database, () => {
      [1n, 2n, 3n].forEach((aggregateSequence) =>
        appendEvent(database, {
          aggregateId: "old",
          aggregateSequence,
          aggregateType: "session",
          kind: "session.created",
          payloadJson: "{}",
          recordedAt: old,
          version: 1,
        }),
      );
    });
    const semaphore = yield* Semaphore.make(1);
    const store = makeEventJournalDatabaseOperations(database, semaphore, {
      status: makeEventJournalStatus(database),
    });
    return { database, directory, semaphore, store };
  }),
  ({ database, directory }) =>
    Effect.sync(() => {
      if (database.isOpen) database.close();
      rmSync(directory, { force: true, recursive: true });
    }),
);

describe("the event pruner on a real journal", () => {
  it.effect("finishes before the Node closes the database", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { database, store } = yield* realJournal;
        yield* TestClock.setTime(Date.now());
        const events: string[] = [];
        const traced: EventPrunerStore = {
          ...store,
          pruneEventJournalBatch: (input) =>
            Effect.sync(() => events.push("batch")).pipe(
              Effect.flatMap(() => store.pruneEventJournalBatch(input)),
            ),
        };
        yield* Effect.scoped(
          Effect.gen(function* () {
            // Finalizers run in reverse: the pruner stops before this one closes the database.
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                events.push("close");
                database.close();
              }),
            );
            yield* Effect.forkScoped(runEventPruner(traced));
            yield* TestClock.adjust("60 seconds");
          }),
        );
        yield* TestClock.adjust("1 hour");
        expect(events).toEqual(["batch", "close"]);
      }),
    ),
  );

  it.effect(
    "lets an append through while the pruner yields between batches",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { database, semaphore, store } = yield* realJournal;
          yield* TestClock.setTime(Date.now());
          const events: string[] = [];
          // The first batch reports more size-driven work, so the run yields and goes on.
          let calls = 0;
          const traced: EventPrunerStore = {
            ...store,
            pruneEventJournalBatch: (input) =>
              store.pruneEventJournalBatch(input).pipe(
                Effect.map((batch) => {
                  calls += 1;
                  events.push("batch");
                  return calls === 1
                    ? { ...batch, bySize: true, more: true }
                    : batch;
                }),
              ),
          };
          const pruner = yield* Effect.forkChild(runEventPruner(traced));
          yield* TestClock.adjust("60 seconds");
          // The run now sleeps its 50 ms yield with the writer free.
          const append = yield* Effect.forkChild(
            semaphore.withPermit(
              Effect.sync(() => {
                inImmediateTransaction(database, () =>
                  appendEvent(database, {
                    aggregateId: "new",
                    aggregateSequence: 1n,
                    aggregateType: "session",
                    kind: "session.created",
                    payloadJson: "{}",
                    recordedAt: new Date().toISOString(),
                    version: 1,
                  }),
                );
                events.push("append");
              }),
            ),
          );
          yield* Fiber.join(append);
          yield* TestClock.adjust("50 millis");
          yield* Fiber.interrupt(pruner);
          expect(events).toEqual(["batch", "append", "batch"]);
        }),
      ),
  );
});
