import type { Semaphore } from "effect";

import { queueResumesAfterAgentExit } from "../../../session/resume/index.js";
import {
  claimQueuedSessionActivation,
  claimReadySessionRecovery,
  claimRecoveryAfterExit,
  claimSessionToolRefresh,
  completeSessionActivation,
  failSessionActivation,
  failSessionActivationRejectingTurns,
  isStaleActivationAttempt,
  listSessionActivations,
  queueSessionRestart,
  readSessionActivation,
  readSessionRestartHandoff,
  readSessionStopRevision,
  recordSyncedSkills,
  setRecoveryExhausted,
} from "../../../session/storage/index.js";
import { showTurn } from "../../../session/turn/storage/index.js";
import type { SqliteDatabase } from "../open/index.js";
import type {
  NodeDatabaseOperations,
  RecoveryAfterExit,
} from "../operations/index.js";

import { withSessionWrite, wrapSessionRead } from "./access.js";
import { resumeWritersOf } from "./resume.js";

export type SessionActivationOperations = Pick<
  NodeDatabaseOperations,
  | "claimQueuedSessionActivation"
  | "claimReadySessionRecovery"
  | "claimSessionRecoveryAfterExit"
  | "claimSessionToolRefresh"
  | "completeSessionActivation"
  | "failSessionActivation"
  | "failSessionActivationRejectingTurns"
  | "listSessionActivations"
  | "queueSessionRestart"
  | "readSessionActivation"
  | "readSessionHarnessVersion"
  | "readSessionRestartHandoff"
  | "readSessionStopRevision"
  | "readSessionWorkingDirectory"
  | "recordSyncedSkills"
  | "setRecoveryExhausted"
>;

type SessionActivationMutationOperations = Omit<
  SessionActivationOperations,
  | "listSessionActivations"
  | "readSessionActivation"
  | "readSessionHarnessVersion"
  | "readSessionRestartHandoff"
  | "readSessionStopRevision"
  | "readSessionWorkingDirectory"
>;

/** A cut turn that continues waits in its queue with its note. */
const queuedAgain = (database: SqliteDatabase, turnId: string): boolean =>
  database
    .prepare(
      `SELECT 1 AS found FROM session_turns
       WHERE turn_id = ? AND state = 'queued' AND resume_text IS NOT NULL`,
    )
    .get(turnId) !== undefined;

const recoverAfterExit = (
  database: SqliteDatabase,
  input: { limit: number; recordedAt: string; sessionId: string },
): RecoveryAfterExit => {
  const outcomes = claimRecoveryAfterExit(database, {
    continueCut: () =>
      queueResumesAfterAgentExit(
        database,
        input,
        resumeWritersOf(database, input.recordedAt),
      ),
    recordedAt: input.recordedAt,
    sessionId: input.sessionId,
  });
  return {
    continued: outcomes
      .map(({ turnId }) => turnId)
      .filter((turnId) => queuedAgain(database, turnId)),
    outcomes,
  };
};

const makeSessionRecoveryAfterExitOperation = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionActivationMutationOperations,
  "claimSessionRecoveryAfterExit"
> => ({
  claimSessionRecoveryAfterExit: ({ limit, sessionId }) =>
    withSessionWrite(
      semaphore,
      "The session recovery could not be claimed.",
      (recordedAt) =>
        recoverAfterExit(database, { limit, recordedAt, sessionId }),
    ),
});

const makeSessionActivationClaimOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionActivationMutationOperations,
  | "claimQueuedSessionActivation"
  | "claimReadySessionRecovery"
  | "queueSessionRestart"
> => ({
  claimQueuedSessionActivation: (sessionId) =>
    withSessionWrite(
      semaphore,
      "The session activation could not be claimed.",
      (recordedAt) =>
        claimQueuedSessionActivation(database, sessionId, recordedAt),
    ),
  claimReadySessionRecovery: (sessionId) =>
    withSessionWrite(
      semaphore,
      "The session recovery could not be claimed.",
      (recordedAt) =>
        claimReadySessionRecovery(database, sessionId, recordedAt),
    ),
  queueSessionRestart: (activation) =>
    withSessionWrite(
      semaphore,
      "The Session restart could not be queued.",
      (recordedAt) => queueSessionRestart(database, activation, recordedAt),
    ),
});

const makeSyncedSkillsOperation = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<SessionActivationOperations, "recordSyncedSkills"> => ({
  recordSyncedSkills: (sessionId, syncedSkills) =>
    withSessionWrite(
      semaphore,
      "The Session's synced Skills could not be recorded.",
      (recordedAt) => {
        recordSyncedSkills(database, {
          recordedAt,
          sessionId,
          ...(syncedSkills === undefined ? {} : { syncedSkills }),
        });
      },
    ),
});

const makeSessionToolRefresh = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<SessionActivationOperations, "claimSessionToolRefresh"> => ({
  claimSessionToolRefresh: (sessionId, refresh) =>
    withSessionWrite(
      semaphore,
      "The Session tool refresh could not be claimed.",
      (recordedAt) =>
        claimSessionToolRefresh(database, sessionId, {
          ...refresh,
          recordedAt,
        }),
    ),
});

const makeSessionRecoveryOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<SessionActivationOperations, "setRecoveryExhausted"> => ({
  setRecoveryExhausted: (activation, failure) =>
    withSessionWrite(
      semaphore,
      "The session recovery reason could not be recorded.",
      (recordedAt) => {
        setRecoveryExhausted({
          activation,
          database,
          ...(failure === undefined ? {} : { failure }),
          recordedAt,
        });
      },
    ),
});

/** Fails the activation unless a later stop replaced its attempt; answers whether it did. */
const failCurrentActivation = (
  database: SqliteDatabase,
  input: Parameters<typeof failSessionActivation>[1],
  recordedAt: string,
): boolean => {
  if (isStaleActivationAttempt(database, input.sessionId, input.stopRevision))
    return false;
  failSessionActivation(database, input, recordedAt);
  return true;
};

const makeSessionActivationCompletionOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionActivationMutationOperations,
  "completeSessionActivation" | "failSessionActivation"
> => ({
  completeSessionActivation: (input) =>
    withSessionWrite(
      semaphore,
      "The session activation could not be completed.",
      (recordedAt) => {
        completeSessionActivation(database, input, recordedAt);
      },
    ),
  failSessionActivation: (input) =>
    withSessionWrite(
      semaphore,
      "The session activation failure could not be persisted.",
      (recordedAt) => failCurrentActivation(database, input, recordedAt),
    ),
});

const makeSessionActivationRejectionOperation = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionActivationMutationOperations,
  "failSessionActivationRejectingTurns"
> => ({
  failSessionActivationRejectingTurns: (input) =>
    withSessionWrite(
      semaphore,
      "The session activation failure could not be persisted.",
      (recordedAt) => {
        failSessionActivationRejectingTurns(database, input, recordedAt);
      },
    ),
});

const makeSessionActivationReadOperations = (database: SqliteDatabase) => ({
  readSessionActivation: (sessionId: string) =>
    wrapSessionRead(() => readSessionActivation(database, sessionId)),
  readSessionWorkingDirectory: (sessionId: string) =>
    wrapSessionRead(
      () => readSessionActivation(database, sessionId)?.workingDirectory,
    ),
});

export const makeSessionActivationOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): SessionActivationOperations => ({
  ...makeSessionActivationClaimOperations(database, semaphore),
  ...makeSessionRecoveryAfterExitOperation(database, semaphore),
  ...makeSessionActivationCompletionOperations(database, semaphore),
  ...makeSessionActivationRejectionOperation(database, semaphore),
  ...makeSessionRecoveryOperations(database, semaphore),
  ...makeSessionToolRefresh(database, semaphore),
  ...makeSyncedSkillsOperation(database, semaphore),
  ...makeSessionActivationReadOperations(database),
  listSessionActivations: (status, limit) =>
    wrapSessionRead(() => listSessionActivations(database, status, limit)),
  readSessionHarnessVersion: (sessionId) =>
    wrapSessionRead(
      () => readSessionActivation(database, sessionId)?.executableVersion,
    ),
  readSessionRestartHandoff: (input) =>
    wrapSessionRead(() =>
      readSessionRestartHandoff(
        database,
        input,
        (turnId) => showTurn(database, turnId).turn,
      ),
    ),
  readSessionStopRevision: (sessionId) =>
    wrapSessionRead(() => readSessionStopRevision(database, sessionId)),
});
