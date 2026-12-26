import { Effect, type Semaphore } from "effect";

import { queueResumesAfterStop } from "../../../session/resume/index.js";
import { acknowledgeHandoff } from "../../../session/storage/index.js";
import {
  cancelQueuedTurn,
  claimAdoptedQueuedTurn,
  claimNextQueuedTurn,
  completeTurn,
  editQueuedTurn,
  failPendingSessionTurns,
  failPendingSessionTurnsForRepositoryChange,
  failTurn,
  holdsContinuedTurn,
  interruptTurn,
  markTurnRunning,
  promoteQueuedTurn,
  readTurnAttachmentContent,
  readTurnQueue,
  reconcileInFlightTurnInterrupts,
  reconcileInFlightTurns,
  recordTurnCompaction,
  setTurnSignal,
} from "../../../session/turn/storage/index.js";
import { inImmediateTransaction } from "../../transaction/index.js";
import type { SqliteDatabase } from "../open/index.js";
import type { NodeDatabaseOperations } from "../operations/index.js";

import { withSessionWrite, wrapSessionRead, writeSession } from "./access.js";
import { resumeWritersOf } from "./resume.js";
import { makeTurnInterruptOperations } from "./turn-interrupt.js";

export type SessionTurnLifecycleOperations = Pick<
  NodeDatabaseOperations,
  | "acknowledgeTurnInterrupt"
  | "claimNextQueuedTurn"
  | "claimPreparedTurnInterrupt"
  | "completeTurn"
  | "failPendingSessionTurns"
  | "failPendingSessionTurnsForRepositoryChange"
  | "failTurn"
  | "fenceTurnInterruptUnknown"
  | "interruptTurn"
  | "markTurnRunning"
  | "prepareTurnInterrupt"
  | "readTurnInterrupt"
  | "reconcileInFlightTurns"
  | "recordTurnCompaction"
  | "resumeCutSessions"
  | "settleRuntimeTurnInterrupt"
  | "settleTurnInterrupt"
  | "setTurnSignal"
>;

const noTurn: ReturnType<typeof claimNextQueuedTurn> = undefined;

/** Reads the refusal after taking the lock, so a claim that waited for the lock obeys it. */
const makeClaimNextTurn =
  (
    database: SqliteDatabase,
    semaphore: Semaphore.Semaphore,
  ): SessionTurnLifecycleOperations["claimNextQueuedTurn"] =>
  (sessionId, refuseWhen = Effect.succeed(false), adoptedTurnId) =>
    semaphore.withPermit(
      refuseWhen.pipe(
        Effect.flatMap((refused) =>
          refused
            ? Effect.succeed(noTurn)
            : writeSession(
                "The queued turn could not be claimed.",
                (recordedAt) =>
                  adoptedTurnId === undefined
                    ? claimNextQueuedTurn(database, sessionId, recordedAt)
                    : claimAdoptedQueuedTurn(database, sessionId, {
                        adoptedTurnId,
                        recordedAt,
                      }),
              ),
        ),
      ),
    );

const makeTurnDispatchOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionTurnLifecycleOperations,
  "claimNextQueuedTurn" | "markTurnRunning" | "reconcileInFlightTurns"
> => ({
  claimNextQueuedTurn: makeClaimNextTurn(database, semaphore),
  markTurnRunning: ({ isDeclaredCommand, ...input }) =>
    withSessionWrite(
      semaphore,
      "The running turn could not be persisted.",
      (recordedAt) =>
        // An ordinary turn's start delivers the Session's pending handoff, in one commit.
        inImmediateTransaction(database, () => {
          const turn = markTurnRunning(database, input, recordedAt);
          if (isDeclaredCommand?.(turn.input.text) === false)
            acknowledgeHandoff(database, turn.sessionId);
          return turn;
        }),
    ),
  reconcileInFlightTurns: () =>
    withSessionWrite(
      semaphore,
      "The in-flight turns could not be reconciled.",
      (recordedAt) =>
        reconcileInFlightTurns(database, recordedAt) +
        reconcileInFlightTurnInterrupts(database, recordedAt),
    ),
});

const makeTurnResumeOperation = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<SessionTurnLifecycleOperations, "resumeCutSessions"> => ({
  resumeCutSessions: (input) =>
    withSessionWrite(
      semaphore,
      "The automatic resumes could not be persisted.",
      (recordedAt) =>
        queueResumesAfterStop(
          database,
          { ...input, recordedAt },
          resumeWritersOf(database, recordedAt),
        ),
    ),
});

const makeTurnSignalOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionTurnLifecycleOperations,
  "recordTurnCompaction" | "setTurnSignal"
> => ({
  recordTurnCompaction: (input) =>
    withSessionWrite(
      semaphore,
      "The turn compaction could not be persisted.",
      (recordedAt) => recordTurnCompaction(database, input, recordedAt),
    ),
  setTurnSignal: (input) =>
    withSessionWrite(
      semaphore,
      "The turn signal could not be persisted.",
      (recordedAt) => setTurnSignal(database, input, recordedAt),
    ),
});

const makePendingTurnFailureOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionTurnLifecycleOperations,
  "failPendingSessionTurns" | "failPendingSessionTurnsForRepositoryChange"
> => ({
  failPendingSessionTurns: (sessionId) =>
    withSessionWrite(
      semaphore,
      "The failed session turns could not be reconciled.",
      (recordedAt) => failPendingSessionTurns(database, sessionId, recordedAt),
    ),
  failPendingSessionTurnsForRepositoryChange: (sessionId) =>
    withSessionWrite(
      semaphore,
      "The repository-changed session turns could not be reconciled.",
      (recordedAt) =>
        failPendingSessionTurnsForRepositoryChange(
          database,
          sessionId,
          recordedAt,
        ),
    ),
});

const makeTurnFailureOperation = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<SessionTurnLifecycleOperations, "failTurn"> => ({
  failTurn: (input) =>
    withSessionWrite(
      semaphore,
      "The failed turn outcome could not be persisted.",
      (recordedAt) => failTurn(database, input, recordedAt),
    ),
});

const makeTurnCompletionOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): Pick<SessionTurnLifecycleOperations, "completeTurn" | "interruptTurn"> => ({
  completeTurn: (input) =>
    withSessionWrite(
      semaphore,
      "The completed turn could not be persisted.",
      (recordedAt) => completeTurn(database, input, recordedAt),
    ),
  interruptTurn: (turnId) =>
    withSessionWrite(
      semaphore,
      "The interrupted turn outcome could not be persisted.",
      (recordedAt) => interruptTurn(database, turnId, recordedAt),
    ),
});

export const makeSessionTurnLifecycleOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): SessionTurnLifecycleOperations => ({
  ...makeTurnDispatchOperations(database, semaphore),
  ...makeTurnResumeOperation(database, semaphore),
  ...makeTurnSignalOperations(database, semaphore),
  ...makeTurnCompletionOperations(database, semaphore),
  ...makeTurnInterruptOperations(database, semaphore),
  ...makePendingTurnFailureOperations(database, semaphore),
  ...makeTurnFailureOperation(database, semaphore),
});

export type TurnQueueOperations = Pick<
  NodeDatabaseOperations,
  | "cancelTurn"
  | "editTurn"
  | "holdsContinuedTurn"
  | "promoteTurn"
  | "readTurnAttachments"
  | "readTurnQueue"
>;

export const makeTurnQueueOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
): TurnQueueOperations => ({
  cancelTurn: (input) =>
    withSessionWrite(
      semaphore,
      "The Maia turn cancel could not be persisted.",
      (recordedAt) => cancelQueuedTurn(database, input, recordedAt),
    ),
  editTurn: (input) =>
    withSessionWrite(
      semaphore,
      "The Maia turn edit could not be persisted.",
      (recordedAt) => editQueuedTurn(database, input, recordedAt),
    ),
  holdsContinuedTurn: (sessionId) =>
    wrapSessionRead(() => holdsContinuedTurn(database, sessionId)),
  promoteTurn: (input) =>
    withSessionWrite(
      semaphore,
      "The Maia turn promote could not be persisted.",
      (recordedAt) => promoteQueuedTurn(database, input, recordedAt),
    ),
  readTurnAttachments: (turnId) =>
    wrapSessionRead(() => readTurnAttachmentContent(database, turnId)),
  readTurnQueue: (sessionId) =>
    wrapSessionRead(() => readTurnQueue(database, sessionId)),
});
