import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";

import { type Clock, Effect, type Scope } from "effect";

import { openBootstrapDatabase } from "./bootstrap-database.js";

const LOCKED = 0;
const SAMPLED = 1;
const PASSED = 2;
const SAMPLE_WAIT_MILLISECONDS = 150;
const HOLD_AFTER_PASS_MILLISECONDS = 50;
const START_TIMEOUT_MILLISECONDS = 30_000;

const HOLDER_SOURCE = `
const { workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const flags = new Int32Array(workerData.flags);
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const database = new DatabaseSync(workerData.path);
database.exec("BEGIN IMMEDIATE");
Atomics.store(flags, ${String(LOCKED)}, 1);
Atomics.notify(flags, ${String(LOCKED)});
Atomics.wait(flags, ${String(SAMPLED)}, 0, ${String(SAMPLE_WAIT_MILLISECONDS)});
Atomics.store(flags, ${String(PASSED)}, 1);
Atomics.wait(sleeper, 0, 0, ${String(HOLD_AFTER_PASS_MILLISECONDS)});
database.exec("ROLLBACK");
database.close();
`;

type Instants = { readonly after: number; readonly before: number };

export type LockedDatabase = {
  readonly clock: Clock.Clock;
  readonly database: DatabaseSync;
};

type Holder = LockedDatabase & {
  readonly root: string;
  readonly worker: Worker;
};

const makeClock = (flags: Int32Array, instants: Instants): Clock.Clock => {
  const read = (): number => {
    Atomics.store(flags, SAMPLED, 1);
    Atomics.notify(flags, SAMPLED);
    return Atomics.load(flags, PASSED) === 1 ? instants.after : instants.before;
  };
  return {
    currentTimeMillis: Effect.sync(read),
    currentTimeMillisUnsafe: read,
    currentTimeNanos: Effect.sync(() => BigInt(read()) * 1_000_000n),
    currentTimeNanosUnsafe: () => BigInt(read()) * 1_000_000n,
    monotonicTimeNanos: Effect.succeed(0n),
    monotonicTimeNanosUnsafe: () => 0n,
    sleep: () => Effect.void,
  };
};

const startHolder = (instants: Instants): Holder => {
  const root = mkdtempSync(join(tmpdir(), "maia-lock-holder-"));
  const path = join(root, "node.sqlite");
  const database = openBootstrapDatabase(path);
  const shared = new SharedArrayBuffer(12);
  const flags = new Int32Array(shared);
  const worker = new Worker(HOLDER_SOURCE, {
    eval: true,
    workerData: { flags: shared, path },
  });
  Atomics.wait(flags, LOCKED, 0, START_TIMEOUT_MILLISECONDS);
  if (Atomics.load(flags, LOCKED) !== 1)
    throw new Error("The lock holder did not take the write lock.");
  return { clock: makeClock(flags, instants), database, root, worker };
};

const stopHolder = ({ database, root, worker }: Holder) =>
  Effect.promise(() => worker.terminate()).pipe(
    Effect.andThen(
      Effect.sync(() => {
        database.close();
        rmSync(root, { force: true, recursive: true });
      }),
    ),
  );

export const holdWriteLock = (
  instants: Instants,
): Effect.Effect<LockedDatabase, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => startHolder(instants)),
    stopHolder,
  );
