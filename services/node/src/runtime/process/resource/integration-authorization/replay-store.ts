import type { DatabaseSync } from "node:sqlite";

import { Option, Schema } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../errors/index.js";

import type {
  CommandInput,
  IntegrationReplayMethod,
  ReplayResult,
  ReplayRow,
} from "./contract.js";
import { parseJson, requireCommandInput } from "./policy.js";

/*
 * One rule for a wall clock that steps back, for every command of this
 * store:
 *
 * - The store keeps the latest clock time any command brought, the
 *   high-water mark. A command raises it in its own transaction, so a
 *   command the store refuses, or a stop before it commits, leaves it as it
 *   was. An apply refused because its plan expired still raises it: that
 *   refusal proves the clock reached its time.
 * - What already happened, a permit or a revocation settling, records the
 *   clock's time or the high-water mark, whichever is later, and the store
 *   never refuses it: recorded times never move backward.
 * - The store refuses new work, issuing, dispatching or starting a permit
 *   and applying a plan, retryably while the clock is behind the high-water
 *   mark. It then judges expiry at a time no earlier than any it saw, so an
 *   expired plan or permit never becomes valid again.
 */
const RAISE_CLOCK_SQL = `UPDATE integration_authorization_clock
 SET high_water_ms = ?
 WHERE singleton = 1 AND high_water_ms < ?`;

const decodeHighWaterRow = Schema.decodeUnknownOption(
  Schema.Struct({ highWaterMs: Schema.Number }),
);

/** The latest clock time a command of this store brought. */
const storeHighWaterMs = (database: DatabaseSync): number => {
  const row = decodeHighWaterRow(
    database
      .prepare(
        "SELECT high_water_ms AS highWaterMs FROM integration_authorization_clock WHERE singleton = 1",
      )
      .get(),
  );
  if (Option.isSome(row)) return row.value.highWaterMs;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The integration authorization clock row is missing or malformed.",
  );
};

/**
 * Raises the high-water mark to `recordedAtMs`. A time at or behind the
 * mark, including one before 1970, writes nothing, and the update never
 * lowers it, whichever connection wrote last.
 */
const raiseStoreClock = (
  database: DatabaseSync,
  recordedAtMs: number,
): void => {
  if (recordedAtMs <= storeHighWaterMs(database)) return;
  try {
    database.prepare(RAISE_CLOCK_SQL).run(recordedAtMs, recordedAtMs);
  } catch {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The integration authorization store could not record the latest clock time.",
      true,
    );
  }
};

const PLAN_EXPIRED_MESSAGE = "The integration plan expired before apply.";

/** An apply refused because its plan expired at the command's time. */
export const planExpiredBeforeApply = (): NodeRuntimeError =>
  makeNodeRuntimeError("storage_conflict", PLAN_EXPIRED_MESSAGE, false);

const provesClockTime = (error: unknown): boolean =>
  error instanceof NodeRuntimeError && error.message === PLAN_EXPIRED_MESSAGE;

/** The time a record of what already happened carries: never before `floorMs` or the high-water mark. */
export const recordedTimeAfter = (
  database: DatabaseSync,
  clock: { readonly recordedAt: string; readonly recordedAtMs: number },
  floorMs: number,
): { readonly recordedAt: string; readonly recordedAtMs: number } => {
  const latestMs = Math.max(storeHighWaterMs(database), floorMs);
  return clock.recordedAtMs >= latestMs
    ? clock
    : { recordedAt: new Date(latestMs).toISOString(), recordedAtMs: latestMs };
};

/** Refuses new work, retryably, while the clock is behind the high-water mark. */
export const requireClockCaughtUp = (
  database: DatabaseSync,
  recordedAtMs: number,
): void => {
  if (recordedAtMs < storeHighWaterMs(database)) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Node's clock is behind the latest time the integration authorization store recorded; try again once the clock passes it.",
      true,
    );
  }
};

const replayRow = (
  database: DatabaseSync,
  commandId: string,
): ReplayRow | undefined =>
  database
    .prepare(
      `SELECT
        method AS method,
        request_digest AS requestDigest,
        result_json AS resultJson
       FROM integration_authorization_command_replays
       WHERE command_id = ?`,
    )
    .get(commandId) as ReplayRow | undefined;

const assertReplayMatchesInput = (
  existing: ReplayRow,
  input: CommandInput & { readonly method: IntegrationReplayMethod },
): void => {
  if (
    existing.method === input.method &&
    existing.requestDigest === input.requestDigest
  ) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The command identifier was reused with different integration authorization input.",
  );
};

const persistReplay = (
  database: DatabaseSync,
  input: CommandInput & { readonly method: IntegrationReplayMethod },
  result: unknown,
): void => {
  database
    .prepare(
      `INSERT INTO integration_authorization_command_replays(
        command_id, method, request_digest, result_json, created_at
      ) VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      input.commandId,
      input.method,
      input.requestDigest,
      JSON.stringify(result),
      input.recordedAt,
    );
};

const replayDuplicate = <TResult extends Record<string, unknown>>(
  existing: ReplayRow,
): ReplayResult<TResult> => {
  const duplicate = parseJson(
    existing.resultJson,
    "The integration authorization replay result",
  ) as TResult;
  return { ...duplicate, delivery: "duplicate" };
};

const runReplayTransaction = <TResult extends Record<string, unknown>>(
  database: DatabaseSync,
  run: () => ReplayResult<TResult>,
): ReplayResult<TResult> => {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

type ReplayInput = CommandInput & {
  readonly method: IntegrationReplayMethod;
};

type ReplayOperation<TResult> =
  | (() => TResult)
  | {
      readonly onNewResult: (result: TResult) => void;
      readonly run: () => TResult;
    };

/** Answers a replayed command from its record, or runs it and records it. */
const replayOrRun = <TResult extends Record<string, unknown>>(
  database: DatabaseSync,
  input: ReplayInput,
  operation: ReplayOperation<TResult>,
): ReplayResult<TResult> => {
  const existing = replayRow(database, input.commandId);
  if (existing !== undefined) {
    assertReplayMatchesInput(existing, input);
    return replayDuplicate<TResult>(existing);
  }
  const run = typeof operation === "function" ? operation : operation.run;
  const result = run();
  if (typeof operation !== "function") operation.onNewResult(result);
  persistReplay(database, input, result);
  return { ...result, delivery: "new" };
};

export const withReplay = <TResult extends Record<string, unknown>>(
  database: DatabaseSync,
  input: ReplayInput,
  operation: ReplayOperation<TResult>,
): ReplayResult<TResult> => {
  requireCommandInput(input);
  const recordedAtMs = Date.parse(input.recordedAt);
  try {
    return runReplayTransaction(database, () => {
      raiseStoreClock(database, recordedAtMs);
      return replayOrRun(database, input, operation);
    });
  } catch (error) {
    if (provesClockTime(error)) raiseStoreClock(database, recordedAtMs);
    throw error;
  }
};
