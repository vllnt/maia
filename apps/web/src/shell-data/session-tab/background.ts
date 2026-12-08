import type {
  SessionBackgroundCancelConfirmResult,
  SessionBackgroundCancelPreviewResult,
  SessionBackgroundListResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  type Connection,
  type Fault,
  readNode,
  type WriteFailure,
  writeNode,
} from "../../connection";
import { runningJobsOf } from "../../preview-shell/session-tab";

/** The Session's background jobs as its harness reports them now (`session.background.list`). */
export const readBackgroundJobs = (
  sessionId: string,
): Effect.Effect<SessionBackgroundListResult, Fault, Connection> =>
  readNode((client, options) =>
    client.call("session.background.list", { sessionId }, options),
  );

/** The count of the Session's jobs that run now; 0 when the Node sees no harness of it. */
export const readRunningJobs = (
  sessionId: string,
): Effect.Effect<number, Fault, Connection> =>
  readBackgroundJobs(sessionId).pipe(Effect.map(runningJobsOf));

/** Asks the Node what stopping one running job would stop (`session.background.cancel.preview`). Nothing stops yet. */
export const previewJobStop = (
  sessionId: string,
  jobId: string,
): Effect.Effect<
  SessionBackgroundCancelPreviewResult,
  WriteFailure,
  Connection
> =>
  writeNode((client, { commandId, options }) =>
    client.call(
      "session.background.cancel.preview",
      { commandId, jobId, sessionId },
      options,
    ),
  );

/**
 * Confirms the stop the person read (`session.background.cancel.confirm`),
 * under the preview's own command id, repeating what the preview sealed:
 * a retry reconciles with the first receipt and stops nothing twice.
 */
export const confirmJobStop = (
  sealed: SessionBackgroundCancelPreviewResult,
): Effect.Effect<
  SessionBackgroundCancelConfirmResult,
  WriteFailure,
  Connection
> =>
  writeNode(
    (client, { commandId, options }) =>
      client.call(
        "session.background.cancel.confirm",
        {
          commandId,
          inputDigest: sealed.inputDigest,
          jobId: sealed.jobId,
          proof: sealed.proof,
          sessionId: sealed.sessionId,
          validUntil: sealed.validUntil,
        },
        options,
      ),
    sealed.commandId,
  );
