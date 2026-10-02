import type { DatabaseSync } from "node:sqlite";

import { DateTime, Effect } from "effect";

import {
  recoverExecutionCommandOperations,
  recoverExecutionFileReadOperations,
  recoverExecutionRelocationOperations,
  recoverExecutionWorktreeCheckpoints,
  recoverExecutionWorktreeOperations,
} from "../../execution/storage/index.js";
import { revokeActiveInvocationSessionAttachments } from "../../invocation-context/index.js";
import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { recoverLiveTerminalAuthorityAfterNodeRestart } from "../../terminal/storage/live/index.js";
import { reconcileInFlightVoicePiRelays } from "../../voice/index.js";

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
