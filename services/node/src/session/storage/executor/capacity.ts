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
  ignoreSessionId?: string,
): number =>
  decodeCount(
    database
      .prepare(
        `SELECT count(*) AS value FROM session_runtime_activations AS activation
         JOIN session_current_binding AS binding USING (session_id)
         WHERE binding.connection_id = ? AND activation.session_id <> ?
           AND activation.status IN ('queued', 'launching', 'recovering', 'ready')`,
      )
      .get(connectionId, ignoreSessionId ?? ""),
  ).value;

/**
 * Per-account admission for vendor executor Sessions: the account must be
 * enabled, outside a vendor-reported limit window and below its slot cap.
 */
type CapacityOptions = {
  readonly earlyProbeReset?: string;
  readonly ignoreSessionId?: string;
  readonly recordedAt: string;
};

const failCap = (message: string): never => {
  throw makeSaturatedError("account", message);
};

export const requireExecutorCapacity = (
  database: DatabaseSync,
  executor: SessionExecutor,
  { earlyProbeReset, ignoreSessionId, recordedAt }: CapacityOptions,
): void => {
  const c = readStoredConnection(database, executor.connectionId);
  if (c.state !== "enabled")
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The executor connection is disabled. Enable the connection or choose another one.",
    );
  if (
    c.limitedUntil !== null &&
    c.limitedUntil > recordedAt &&
    c.limitedUntil !== earlyProbeReset
  )
    failCap(`The executor connection is limited until ${c.limitedUntil}.`);
  const live = liveExecutorSessions(
    database,
    executor.connectionId,
    ignoreSessionId,
  );
  if (live >= c.maxConcurrentSessions)
    failCap("The executor connection has no free Session slot.");
};
