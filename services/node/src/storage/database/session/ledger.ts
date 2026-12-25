import type {
  SessionEventsListParameters,
  SessionListParameters,
  SessionSearchParameters,
  TurnAttachmentLimits,
} from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import {
  type AdmissionCaps,
  readAdmissionCaps,
  readAutoResumeLimit,
  readTurnAttachmentLimits,
} from "../../../configuration/index.js";
import {
  createSession,
  listSessionEvents,
  readPlacement,
  readSessionDefaults,
  requireSuccessorStart,
  searchSessions,
  startSession,
} from "../../../session/storage/index.js";
import { makeSessionMailboxDatabaseOperations } from "../../../session/storage/mailbox/index.js";
import { readSessionContextBreakdown } from "../../../session/storage/projection/index.js";
import {
  findSessionGrantRefusal,
  findSessionHold,
  listSessions,
  readSession,
  type SessionListAttentionContext,
  sessionRuntimeProfile,
  showSession,
} from "../../../session/storage/record/index.js";
import {
  checkTurnSend,
  listCompletedTurns,
  listManagedPiHistory,
  readForkTurn,
  readRerunTurn,
  readSessionAttachment,
  sendTurn,
  showTurn,
} from "../../../session/turn/storage/index.js";
import type { SqliteDatabase } from "../open/index.js";
import type { NodeDatabaseOperations } from "../operations/index.js";

import { withSessionWrite, wrapSessionRead } from "./access.js";

export type SessionLedgerOperations = Pick<
  NodeDatabaseOperations,
  | "acknowledgeSessionDelivery"
  | "checkSessionInbox"
  | "checkTurnSend"
  | "createSession"
  | "findSessionGrantRefusal"
  | "findSessionHold"
  | "listCompletedTurns"
  | "listManagedPiHistory"
  | "listSessionEvents"
  | "listSessions"
  | "readForkTurn"
  | "readPlacement"
  | "readRerunTurn"
  | "readSessionAttachment"
  | "readSessionContextBreakdown"
  | "readSessionDefaults"
  | "readSessionIdentity"
  | "readSessionRuntimeSettings"
  | "requireSuccessorStart"
  | "searchSessions"
  | "sendSessionMessage"
  | "sendTurn"
  | "showSession"
  | "showTurn"
  | "startSession"
>;

const makeSessionLedgerReadOperations = (database: SqliteDatabase) => ({
  findSessionGrantRefusal: (sessionId: string) =>
    wrapSessionRead(() => findSessionGrantRefusal(database, sessionId)),
  findSessionHold: (sessionId: string) =>
    wrapSessionRead(() => findSessionHold(database, sessionId)),
  listCompletedTurns: (input: Parameters<typeof listCompletedTurns>[1]) =>
    wrapSessionRead(() => listCompletedTurns(database, input)),
  listManagedPiHistory: (sessionId: string) =>
    wrapSessionRead(() => listManagedPiHistory(database, sessionId)),
  listSessionEvents: (input: SessionEventsListParameters) =>
    wrapSessionRead(() => listSessionEvents(database, input)),
  listSessions: (
    input: SessionListParameters,
    attention?: SessionListAttentionContext,
  ) => wrapSessionRead(() => listSessions(database, input, attention)),
  readForkTurn: (input: Parameters<typeof readForkTurn>[1]) =>
    wrapSessionRead(() => readForkTurn(database, input)),
  readRerunTurn: (input: Parameters<typeof readRerunTurn>[1]) =>
    wrapSessionRead(() => readRerunTurn(database, input)),
  readSessionDefaults: (input: Parameters<typeof readSessionDefaults>[1]) =>
    wrapSessionRead(() => readSessionDefaults(database, input)),
  readSessionIdentity: (sessionId: string) =>
    wrapSessionRead(() =>
      sessionRuntimeProfile(readSession(database, sessionId)),
    ),
  showSession: (sessionId: string) =>
    wrapSessionRead(() => showSession(database, sessionId)),
  showTurn: (turnId: string) =>
    wrapSessionRead(() => showTurn(database, turnId)),
});

/** A file a turn of the Session carried, by the digest of its bytes (HTML-ATTACH). */
const makeSessionAttachmentOperations = (database: SqliteDatabase) => ({
  readSessionAttachment: (sessionId: string, sha256: string) =>
    wrapSessionRead(() => readSessionAttachment(database, sessionId, sha256)),
  readSessionContextBreakdown: (sessionId: string) =>
    wrapSessionRead(() => readSessionContextBreakdown(database, sessionId)),
});

/** The full-text search over Session titles and turn text (THREAD-SEARCH). */
const makeSessionSearchOperations = (database: SqliteDatabase) => ({
  searchSessions: (input: SessionSearchParameters) =>
    wrapSessionRead(() => searchSessions(database, input)),
});

/** What the Node reads once at acquisition and the Session operations apply. */
export type SessionSettings = {
  readonly attachmentLimits: TurnAttachmentLimits;
  readonly autoResumeLimit: number;
  readonly caps: AdmissionCaps;
};

export const readSessionSettings = Effect.all({
  attachmentLimits: readTurnAttachmentLimits,
  autoResumeLimit: readAutoResumeLimit,
  caps: readAdmissionCaps,
});

const makeSessionStartOperation =
  (
    database: SqliteDatabase,
    semaphore: Semaphore.Semaphore,
    caps: AdmissionCaps,
  ): SessionLedgerOperations["startSession"] =>
  (input) =>
    withSessionWrite(
      semaphore,
      "The Maia session start could not be persisted.",
      (recordedAt) =>
        startSession(
          database,
          { ...input, maximumActiveSessions: caps.maximumActiveSessions },
          recordedAt,
        ),
    );

const makeSessionPlacementOperation =
  (
    database: SqliteDatabase,
    caps: AdmissionCaps,
  ): SessionLedgerOperations["readPlacement"] =>
  (input) =>
    wrapSessionRead(() =>
      readPlacement(database, {
        ...input,
        maximumActiveSessions: caps.maximumActiveSessions,
      }),
    );

const makeSuccessorStartCheck =
  (
    database: SqliteDatabase,
    caps: AdmissionCaps,
  ): SessionLedgerOperations["requireSuccessorStart"] =>
  (input) =>
    wrapSessionRead(() => {
      requireSuccessorStart(database, {
        ...input,
        maximumActiveSessions: caps.maximumActiveSessions,
      });
    });

const makeTurnSendCheck =
  (
    database: SqliteDatabase,
    semaphore: Semaphore.Semaphore,
  ): NodeDatabaseOperations["checkTurnSend"] =>
  (parameters, resumeStopRevision, usageLimitTurnId) =>
    withSessionWrite(
      semaphore,
      "The Maia turn could not be checked.",
      (recordedAt) => {
        checkTurnSend(
          database,
          { parameters, resumeStopRevision, usageLimitTurnId },
          recordedAt,
        );
      },
    );

export const makeSessionLedgerOperations: (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
  settings: SessionSettings,
) => SessionLedgerOperations = (
  database,
  semaphore,
  { attachmentLimits, caps },
) => ({
  ...makeSessionMailboxDatabaseOperations(database, semaphore),
  ...makeSessionLedgerReadOperations(database),
  readSessionRuntimeSettings: (sessionId) =>
    wrapSessionRead(() => readSession(database, sessionId)),
  ...makeSessionAttachmentOperations(database),
  ...makeSessionSearchOperations(database),
  checkTurnSend: makeTurnSendCheck(database, semaphore),
  createSession: (input) =>
    withSessionWrite(
      semaphore,
      "The Maia session could not be persisted.",
      (recordedAt) => createSession(database, input, recordedAt),
    ),
  readPlacement: makeSessionPlacementOperation(database, caps),
  requireSuccessorStart: makeSuccessorStartCheck(database, caps),
  sendTurn: (input) =>
    withSessionWrite(
      semaphore,
      "The Maia turn could not be persisted.",
      (recordedAt) =>
        sendTurn(database, { ...input, attachmentLimits }, recordedAt),
    ),
  startSession: makeSessionStartOperation(database, semaphore, caps),
});
