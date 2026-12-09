import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { readStoredConnection } from "../../../connection/index.js";
import {
  makeNodeRuntimeError,
  makeSaturatedError,
} from "../../../runtime/errors/index.js";

import type { SessionExecutor } from "./binding.js";

const countSchema = Schema.Struct({ value: Schema.Number });
const decodeCount = Schema.decodeUnknownSync(countSchema);

/**
 * Sessions on an account that hold or are acquiring a runtime: what its slot
 * cap bounds. A created Session that never started holds none.
 */
export const liveExecutorSessions = (
  database: DatabaseSync,
  connectionId: string,
): number =>
  decodeCount(
    database
      .prepare(
        `SELECT count(*) AS value FROM session_runtime_activations AS activation
         JOIN session_executor_bindings AS binding USING (session_id)
         WHERE binding.connection_id = ?
           AND activation.status IN ('queued', 'launching', 'recovering', 'ready')`,
      )
      .get(connectionId),
  ).value;

/**
 * Per-account admission for vendor executor Sessions: the account must be
 * enabled, outside a vendor-reported limit window and below its slot cap.
 */
export const requireExecutorCapacity = (
  database: DatabaseSync,
  executor: SessionExecutor,
  window: { readonly earlyProbeReset?: string; readonly recordedAt: string },
): void => {
  const { earlyProbeReset, recordedAt } = window;
  const connection = readStoredConnection(database, executor.connectionId);
  if (connection.state !== "enabled")
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The executor connection is disabled. Enable the connection or choose another one.",
    );
  if (
    connection.limitedUntil !== null &&
    connection.limitedUntil > recordedAt &&
    connection.limitedUntil !== earlyProbeReset
  )
    throw makeSaturatedError(
      "account",
      `The executor connection is limited until ${connection.limitedUntil}.`,
    );
  if (
    liveExecutorSessions(database, executor.connectionId) >=
    connection.maxConcurrentSessions
  )
    throw makeSaturatedError(
      "account",
      "The executor connection has no free Session slot.",
    );
};
