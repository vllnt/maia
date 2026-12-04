import type { DatabaseSync } from "node:sqlite";

import type {
  SessionPinResult,
  SessionRenameResult,
  SessionResumeParameters,
  SessionResumeResult,
  SessionStopResult,
} from "@maiaos/protocol";
import { DateTime, Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  makeSessionLaunchGate,
  type SessionLaunchGate,
  sessionRuntimePolicy,
} from "../runtime/index.js";

import {
  resumeSession,
  type SessionLifecycleInput,
  stopSession,
  stopSessionByNode,
} from "./lifecycle-command.js";
import { pinSession, type SessionPinInput } from "./pin.js";
import { renameSession, type SessionRenameInput } from "./rename.js";

export type SessionLifecycleDatabaseOperations = {
  /** The launch work in flight before a runtime registers a Session; a stop or archive cancels it. */
  readonly launches: SessionLaunchGate;
  readonly pinSession: (
    input: SessionPinInput,
  ) => Effect.Effect<SessionPinResult, NodeRuntimeError>;
  readonly renameSession: (
    input: SessionRenameInput,
  ) => Effect.Effect<SessionRenameResult, NodeRuntimeError>;
  readonly resumeSession: (
    input: SessionLifecycleInput<SessionResumeParameters>,
  ) => Effect.Effect<SessionResumeResult, NodeRuntimeError>;
  readonly stopSession: (
    input: SessionLifecycleInput,
  ) => Effect.Effect<SessionStopResult, NodeRuntimeError>;
  /** A stop the Node makes on its own; see `stopSessionByNode`. */
  readonly stopSessionByNode: (
    input: Omit<SessionLifecycleInput, "requestDigest">,
  ) => Effect.Effect<SessionStopResult, NodeRuntimeError>;
};

const withWrite = <TValue>(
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

/** A stop, serialized with every other storage write. */
const persistedStop =
  <TInput>(
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
    stop: (
      database: DatabaseSync,
      input: TInput,
      recordedAt: string,
    ) => SessionStopResult,
  ) =>
  (input: TInput) =>
    withWrite(
      semaphore,
      "The Maia session stop could not be persisted.",
      (at) => stop(database, input, at),
    );

/** Session stop, resume, rename and pin, serialized with every other storage write. */
export const makeSessionLifecycleDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  maximumActiveSessions: number = sessionRuntimePolicy.maximumActiveSessions,
): SessionLifecycleDatabaseOperations => ({
  launches: makeSessionLaunchGate(),
  pinSession: (input) =>
    withWrite(semaphore, "The Maia session pin could not be persisted.", (at) =>
      pinSession(database, input, at),
    ),
  renameSession: (input) =>
    withWrite(
      semaphore,
      "The Maia session rename could not be persisted.",
      (at) => renameSession(database, input, at),
    ),
  resumeSession: (input) =>
    withWrite(
      semaphore,
      "The Maia session resume could not be persisted.",
      (at) => resumeSession(database, { ...input, maximumActiveSessions }, at),
    ),
  stopSession: persistedStop(database, semaphore, stopSession),
  stopSessionByNode: persistedStop(database, semaphore, stopSessionByNode),
});
