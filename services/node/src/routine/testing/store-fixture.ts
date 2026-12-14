import type { DatabaseSync } from "node:sqlite";

import type { RoutineSchedule } from "@maiaos/protocol";
import { Cause, Clock, Effect, Exit, Semaphore } from "effect";
import { expect } from "vitest";

import {
  isRoutineKernelRequest,
  type RoutineRequest,
  type RoutineResult,
} from "../contract.js";
import { makeRoutineDatabaseOperations } from "../database-operations.js";
import { claimDueFires } from "../fires.js";
import type { RoutineStoreContext } from "../record.js";
import { executeRoutineStoreRequest } from "../store.js";

export const actorId = "actor_local_user";
export const template = {
  executor: "claude-code",
  projectId: "project_01",
  prompt: "Summarize yesterday's merged pull requests.",
} as const;
export const schedule = {
  expression: "*/15 * * * *",
  timezone: "UTC",
} as const;
let clock = 0;
/** One strictly increasing second per call keeps every write ordered. */
export const tick = (): string =>
  new Date(
    Date.parse("2026-10-01T09:00:00.000Z") + ++clock * 1000,
  ).toISOString();

/** A clock that always answers `now`. */
export const fixedClock = (now: string): Clock.Clock => {
  const millis = Date.parse(now);
  return {
    currentTimeMillis: Effect.succeed(millis),
    currentTimeMillisUnsafe: () => millis,
    currentTimeNanos: Effect.succeed(BigInt(millis) * 1_000_000n),
    currentTimeNanosUnsafe: () => BigInt(millis) * 1_000_000n,
    monotonicTimeNanos: Effect.succeed(0n),
    monotonicTimeNanosUnsafe: () => 0n,
    sleep: () => Effect.void,
  };
};

/** Runs a routine Effect synchronously at `now`; a failure throws its typed error. */
export const runAt = <TValue, TError>(
  effect: Effect.Effect<TValue, TError>,
  now: string,
): TValue => {
  const exit = Effect.runSyncExit(
    Effect.provideService(effect, Clock.Clock, fixedClock(now)),
  );
  if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
  return exit.value;
};

/** A pause, a resume or a trigger disable runs through the kernel, as the Node runs it; every other request runs on the store. */
export const run = (
  database: DatabaseSync,
  request: RoutineRequest,
  now = tick(),
): RoutineResult => {
  if (isRoutineKernelRequest(request))
    return runAt(
      makeRoutineDatabaseOperations(
        database,
        Semaphore.makeUnsafe(1),
      ).executeRoutineRequest(actorId, request),
      now,
    );
  const context: RoutineStoreContext = { actorId, database, now };
  return executeRoutineStoreRequest(context, request);
};

export const preview = (
  database: DatabaseSync,
  commandId: string,
  overrides: {
    readonly now?: string;
    readonly paused?: boolean;
    readonly schedule?: RoutineSchedule;
    readonly template?: Record<string, string> | typeof template;
  } = {},
) => {
  const result = run(
    database,
    {
      method: "routine.create.preview",
      parameters: {
        commandId,
        name: "Morning digest",
        ...(overrides.paused === undefined ? {} : { paused: overrides.paused }),
        schedule: overrides.schedule ?? schedule,
        template: (overrides.template ?? template) as typeof template,
      },
    },
    overrides.now,
  );
  if (result.method !== "routine.create.preview") throw new Error("preview");
  return result;
};

export const confirmRequest = (
  value: ReturnType<typeof preview>,
): RoutineRequest => ({
  method: "routine.create.confirm",
  parameters: {
    commandId: value.commandId,
    inputDigest: value.inputDigest,
    name: value.name,
    ...(value.paused === undefined ? {} : { paused: value.paused }),
    proof: value.proof,
    schedule: value.schedule,
    template: value.template,
  },
});

export const create = (
  database: DatabaseSync,
  commandId: string,
  overrides: Parameters<typeof preview>[2] = {},
) => {
  const result = run(
    database,
    confirmRequest(preview(database, commandId, overrides)),
  );
  if (result.method !== "routine.create.confirm") throw new Error("confirm");
  return result;
};

export const nextFireAt = (database: DatabaseSync): unknown =>
  database.prepare("SELECT next_fire_at AS value FROM routines").get()?.value;

export type TransitionInput = {
  commandId: string;
  expectedRevision: string;
  routineId: string;
};

export const transition = (
  database: DatabaseSync,
  method: "routine.pause" | "routine.resume",
  input: TransitionInput,
) => {
  const result = run(database, { method, parameters: input });
  if (result.method !== method) throw new Error(method);
  return result;
};

export const conflict = expect.objectContaining({ code: "storage_conflict" });

export const count = (database: DatabaseSync, sql: string): unknown =>
  database.prepare(sql).get()?.value;
export const firesRecorded = (database: DatabaseSync) =>
  count(database, "SELECT COUNT(*) AS value FROM routine_fires");
/** Every fire due at `at`, claimed or failed at its claim. */
export const claimDue = (database: DatabaseSync, at: unknown) =>
  claimDueFires(database, String(at), 32);
/** The one fire due at `at`, claimed. */
export const claimFirst = (database: DatabaseSync, at: unknown) => {
  const [fire] = claimDueFires(database, String(at), 32).claimed;
  if (fire === undefined) throw new Error("claim");
  return fire;
};
/** A turn in a seeded Session; the Session application would hold the foreign keys, so the seed skips them. */
export const seedTurn = (
  database: DatabaseSync,
  input: {
    readonly sessionId: string;
    readonly state: "completed" | "queued" | "running";
    readonly turnId: string;
  },
): void => {
  const { sessionId, state, turnId } = input;
  const at = tick();
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
         runtime_turn_id, response_text, revision, session_revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'Go.', NULLIF(?, ''), NULLIF(?, ''), 1, 1, ?, ?)`,
    )
    .run(
      turnId,
      sessionId,
      `command_${turnId}`,
      state,
      state === "queued" ? "" : `runtime_${turnId}`,
      state === "completed" ? "Done." : "",
      at,
      at,
    );
  database.exec("PRAGMA foreign_keys = ON");
};

/** Settles a seeded turn the way the runtime does, with its runtime turn and response. */
export const completeTurn = (database: DatabaseSync, turnId: string): void => {
  database
    .prepare(
      "UPDATE session_turns SET state = 'completed', runtime_turn_id = ?, response_text = 'Done.' WHERE turn_id = ?",
    )
    .run(`runtime_${turnId}`, turnId);
};
