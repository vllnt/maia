import type { DatabaseSync } from "node:sqlite";

import type { FailureDetail } from "@maiaos/protocol";

import { markSessionActivity } from "../activity/index.js";

import {
  risingUpdatedAtSql,
  type SessionActivationFailureReason,
} from "./activation-record.js";

/** A positively closed native resume becomes a fresh, history-backed launch. */
export const markActivationRestartQueued = (input: {
  readonly database: DatabaseSync;
  readonly recordedAt: string;
  readonly revision: bigint;
  readonly sessionId: string;
}): void => {
  input.database
    .prepare(
      `UPDATE session_runtime_activations SET status = 'queued',
     runtime_thread_id = NULL, runtime_session_id = NULL, executable_version = NULL,
     failure_reason = NULL, failure_code = NULL, failure_message = NULL,
     updated_at = ${risingUpdatedAtSql} WHERE session_id = ?`,
    )
    .run(input.recordedAt, input.sessionId);
  input.database
    .prepare(
      "UPDATE sessions SET state = 'starting', revision = ?, updated_at = ? WHERE session_id = ?",
    )
    .run(input.revision, input.recordedAt, input.sessionId);
  markSessionActivity(input.database, input.sessionId, input.recordedAt);
};

export const markActivationReady = (input: {
  readonly database: DatabaseSync;
  readonly executableVersion: string;
  readonly recordedAt: string;
  readonly revision: bigint;
  readonly runtimeSessionId: string;
  readonly runtimeThreadId: string;
  readonly sessionId: string;
}): void => {
  input.database
    .prepare(
      `UPDATE session_runtime_activations SET status = 'ready',
        runtime_thread_id = ?, runtime_session_id = ?, executable_version = ?,
        failure_code = NULL, failure_message = NULL, updated_at = ${risingUpdatedAtSql}
        WHERE session_id = ?`,
    )
    .run(
      input.runtimeThreadId,
      input.runtimeSessionId,
      input.executableVersion,
      input.recordedAt,
      input.sessionId,
    );
  input.database
    .prepare(
      "UPDATE sessions SET state = 'running', revision = ?, updated_at = ? WHERE session_id = ?",
    )
    .run(input.revision, input.recordedAt, input.sessionId);
  markSessionActivity(input.database, input.sessionId, input.recordedAt);
};

export const markActivationRecovering = (input: {
  readonly database: DatabaseSync;
  readonly recordedAt: string;
  readonly revision: bigint;
  readonly sessionId: string;
}): void => {
  input.database
    .prepare(
      `UPDATE session_runtime_activations SET status = 'recovering',
       updated_at = ${risingUpdatedAtSql} WHERE session_id = ? AND status = 'ready'`,
    )
    .run(input.recordedAt, input.sessionId);
  input.database
    .prepare(
      `UPDATE sessions SET state = 'recovering', revision = ?,
       updated_at = ? WHERE session_id = ? AND state = 'running'`,
    )
    .run(input.revision, input.recordedAt, input.sessionId);
  markSessionActivity(input.database, input.sessionId, input.recordedAt);
};

/**
 * Sets or clears the recovery reason on the activation of this recovery cycle,
 * which `cycle` names by the `updated_at` its start wrote, and moves the
 * Session's revision. A cycle that a resume or a stop replaced matches no row.
 */
export const markRecoveryReason = (input: {
  readonly cycle: string;
  readonly database: DatabaseSync;
  readonly failure?: FailureDetail;
  readonly recordedAt: string;
  readonly revision: bigint;
  readonly sessionId: string;
}): void => {
  input.database
    .prepare(
      `UPDATE session_runtime_activations SET failure_code = NULLIF(?, ''),
        failure_message = NULLIF(?, '')
       WHERE session_id = ? AND status = 'recovering' AND updated_at = ?`,
    )
    .run(
      input.failure?.code ?? "",
      input.failure?.message ?? "",
      input.sessionId,
      input.cycle,
    );
  input.database
    .prepare(
      `UPDATE sessions SET revision = ?, updated_at = ?
       WHERE session_id = ? AND state = 'recovering'`,
    )
    .run(input.revision, input.recordedAt, input.sessionId);
  markSessionActivity(input.database, input.sessionId, input.recordedAt);
};

export const markActivationFailed = (input: {
  readonly database: DatabaseSync;
  readonly failure?: FailureDetail;
  readonly reason: SessionActivationFailureReason;
  readonly recordedAt: string;
  readonly revision: bigint;
  readonly sessionId: string;
}): void => {
  input.database
    .prepare(
      `UPDATE session_runtime_activations SET status = 'failed',
        failure_reason = ?, failure_code = NULLIF(?, ''),
        failure_message = NULLIF(?, ''),
        updated_at = ${risingUpdatedAtSql} WHERE session_id = ?`,
    )
    .run(
      input.reason,
      input.failure?.code ?? "",
      input.failure?.message ?? "",
      input.recordedAt,
      input.sessionId,
    );
  input.database
    .prepare(
      `UPDATE sessions SET state = 'failed', revision = ?, updated_at = ?
       WHERE session_id = ?`,
    )
    .run(input.revision, input.recordedAt, input.sessionId);
  markSessionActivity(input.database, input.sessionId, input.recordedAt);
};
