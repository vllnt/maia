import type { DatabaseSync } from "node:sqlite";

import { DateTime, Effect } from "effect";

import {
  recoverExecutionCommandOperations,
  recoverExecutionFileReadOperations,
  recoverExecutionWorktreeCheckpoints,
  recoverExecutionWorktreeOperations,
} from "../../execution/storage/database-operations.js";
import { recoverExecutionRelocationOperations } from "../../execution/storage/relocation-database-operations.js";
import { revokeActiveInvocationSessionAttachments } from "../../invocation-context/attachment-storage.js";
import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors.js";
import { recoverLiveTerminalAuthorityAfterNodeRestart } from "../../terminal/storage/live/recovery.js";
import { reconcileInFlightVoicePiRelays } from "../../voice/storage.js";

const recoverLiveTerminalStorage = Effect.fn(
  "NodeDatabase.recoverLiveTerminalStorage",
)(function* (database: DatabaseSync): Effect.fn.Return<void, NodeRuntimeError> {
  const recordedAt = DateTime.formatIso(yield* DateTime.now);
  yield* Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The live Terminal authority could not be recovered.",
      ),
    try: () =>
      recoverLiveTerminalAuthorityAfterNodeRestart(database, recordedAt),
  });
});

const recoverVoicePiRelayStorage = Effect.fn(
  "NodeDatabase.recoverVoicePiRelays",
)(function* (database: DatabaseSync): Effect.fn.Return<void, NodeRuntimeError> {
  const recordedAt = DateTime.formatIso(yield* DateTime.now);
  yield* Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "Voice Pi relay recovery failed.",
      ),
    try: () => reconcileInFlightVoicePiRelays(database, recordedAt),
  });
});

const recoverInvocationAttachmentStorage = Effect.fn(
  "NodeDatabase.recoverInvocationAttachments",
)(function* (database: DatabaseSync): Effect.fn.Return<void, NodeRuntimeError> {
  const recordedAt = DateTime.formatIso(yield* DateTime.now);
  yield* Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "Invocation attachment recovery failed.",
      ),
    try: () => revokeActiveInvocationSessionAttachments(database, recordedAt),
  });
});

export const recoverNodeRuntimeStorage = Effect.fn(
  "NodeDatabase.recoverRuntimeStorage",
)(function* (
  database: DatabaseSync,
  schemaVersion: number,
): Effect.fn.Return<void, NodeRuntimeError> {
  if (schemaVersion >= 9) yield* recoverLiveTerminalStorage(database);
  if (schemaVersion >= 16) yield* recoverExecutionCommandOperations(database);
  if (schemaVersion >= 17) yield* recoverExecutionFileReadOperations(database);
  if (schemaVersion >= 18) yield* recoverInvocationAttachmentStorage(database);
  if (schemaVersion >= 21) {
    yield* recoverExecutionWorktreeOperations(database);
    yield* recoverExecutionWorktreeCheckpoints(database);
  }
  if (schemaVersion >= 22)
    yield* recoverExecutionRelocationOperations(database);
  if (schemaVersion >= 26) yield* recoverVoicePiRelayStorage(database);
});
