import type { DatabaseSync } from "node:sqlite";

import type {
  SessionInboxAckParameters,
  SessionInboxAckResult,
  SessionInboxCheckParameters,
  SessionInboxCheckResult,
  SessionMessageSendParameters,
  SessionMessageSendResult,
} from "@maiaos/protocol";
import { DateTime, Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import {
  acknowledgeSessionDelivery,
  checkSessionInbox,
  sendSessionMessage,
} from "./mailbox.js";

export type SessionMailboxDatabaseOperations = {
  readonly acknowledgeSessionDelivery: (input: {
    readonly actorId: string;
    readonly parameters: SessionInboxAckParameters;
    readonly requestDigest: string;
    readonly sessionId: string;
    readonly workspaceId: string;
  }) => Effect.Effect<SessionInboxAckResult, NodeRuntimeError>;
  readonly checkSessionInbox: (input: {
    readonly parameters: SessionInboxCheckParameters;
    readonly sessionId: string;
    readonly workspaceId: string;
  }) => Effect.Effect<SessionInboxCheckResult, NodeRuntimeError>;
  readonly sendSessionMessage: (input: {
    readonly actorId: string;
    readonly parameters: SessionMessageSendParameters;
    readonly requestDigest: string;
    readonly senderSessionId: string;
    readonly workspaceId: string;
  }) => Effect.Effect<SessionMessageSendResult, NodeRuntimeError>;
};

const withMailboxWrite = <TValue>(
  semaphore: Semaphore.Semaphore,
  message: string,
  operation: (recordedAt: string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  semaphore.withPermit(
    Effect.gen(function* () {
      const recordedAt = DateTime.formatIso(yield* DateTime.now);
      return yield* Effect.try({
        catch: (error) => asNodeRuntimeError(error, "storage_failed", message),
        try: () => operation(recordedAt),
      });
    }),
  );

export const makeSessionMailboxDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): SessionMailboxDatabaseOperations => ({
  acknowledgeSessionDelivery: (input) =>
    withMailboxWrite(
      semaphore,
      "The Session delivery acknowledgement could not be persisted.",
      (recordedAt) => acknowledgeSessionDelivery(database, input, recordedAt),
    ),
  checkSessionInbox: (input) =>
    withMailboxWrite(
      semaphore,
      "The Session inbox could not be checked.",
      (recordedAt) => checkSessionInbox(database, input, recordedAt),
    ),
  sendSessionMessage: (input) =>
    withMailboxWrite(
      semaphore,
      "The Session message could not be persisted.",
      (recordedAt) => sendSessionMessage(database, input, recordedAt),
    ),
});
