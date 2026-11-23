import type { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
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
import {
  keptTerminalDirectory,
  makeKeptTerminalRecords,
} from "../../terminal/kept/index.js";
import { recoverLiveTerminalAuthorityAfterNodeRestart } from "../../terminal/storage/live/index.js";
import { reconcileInFlightVoicePiRelays } from "../../voice/index.js";

/** The Terminals whose helper may still hold their tree: the ones with an adoption record. */
const readKeptTerminalIds = (
  stateDirectory: string,
): Effect.Effect<ReadonlySet<string>> =>
  makeKeptTerminalRecords(keptTerminalDirectory(stateDirectory)).pipe(
    Effect.flatMap((records) => records.ids),
    Effect.map((ids) => new Set(ids)),
    Effect.provide(NodeFileSystem.layer),
  );

const recoverLiveTerminalStorage = Effect.fn(
  "NodeDatabase.recoverLiveTerminalStorage",
)(function* (
  database: DatabaseSync,
  stateDirectory: string,
): Effect.fn.Return<void, NodeRuntimeError> {
  const recordedAt = DateTime.formatIso(yield* DateTime.now);
  const kept = yield* readKeptTerminalIds(stateDirectory);
  yield* Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The live Terminal authority could not be recovered.",
      ),
    try: () =>
      recoverLiveTerminalAuthorityAfterNodeRestart(database, recordedAt, kept),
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

/**
 * Settles what a Node restart left unfinished. A running Terminal with an
 * adoption record under the state folder of `paths` stays running for the
 * start-up adoption.
 */
export const recoverNodeRuntimeStorage = Effect.fn(
  "NodeDatabase.recoverRuntimeStorage",
)(function* (
  database: DatabaseSync,
  schemaVersion: number,
  paths: { readonly stateDirectory: string },
): Effect.fn.Return<void, NodeRuntimeError> {
  if (schemaVersion >= 9)
    yield* recoverLiveTerminalStorage(database, paths.stateDirectory);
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
