import type { DatabaseSync } from "node:sqlite";

import type { SessionStreamRecord } from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  appendSessionStreamRecords,
  listSessionStreamRecords,
  listSessionStreamTail,
  measureSessionStreamRange,
  readSessionStreamHead,
  readSessionStreamItemStarts,
  type SessionStreamRange,
  sessionStreamSessionExists,
  type SessionStreamSettlement,
  settleDanglingSessionStreams,
} from "./storage.js";

export type SessionStreamDatabaseOperations = {
  readonly appendSessionStreamRecords: (
    records: readonly SessionStreamRecord[],
  ) => Effect.Effect<number, NodeRuntimeError>;
  readonly listSessionStreamRecords: (
    range: SessionStreamRange & { readonly limit: number },
  ) => Effect.Effect<readonly SessionStreamRecord[], NodeRuntimeError>;
  readonly listSessionStreamTail: (input: {
    readonly limit: number;
    readonly maximumBytes: number;
    readonly sessionId: string;
    readonly throughSequence: number;
  }) => Effect.Effect<readonly SessionStreamRecord[], NodeRuntimeError>;
  readonly measureSessionStreamRange: (
    range: SessionStreamRange,
  ) => Effect.Effect<
    { readonly bytes: number; readonly records: number },
    NodeRuntimeError
  >;
  readonly readSessionStreamHead: (
    sessionId: string,
  ) => Effect.Effect<number, NodeRuntimeError>;
  readonly readSessionStreamItemStarts: (
    sessionId: string,
    itemIds: readonly string[],
  ) => Effect.Effect<readonly SessionStreamRecord[], NodeRuntimeError>;
  readonly sessionStreamSessionExists: (
    sessionId: string,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
  readonly settleDanglingSessionStreams: (input: {
    readonly epoch: string;
    readonly recordedAt: string;
  }) => Effect.Effect<SessionStreamSettlement, NodeRuntimeError>;
};

const read = <TValue>(operation: () => TValue) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The Session stream could not be read.",
      ),
    try: operation,
  });

const SQLITE_CONSTRAINT = 19;
const PRIMARY_RESULT_CODES = 256;

/** SQLite refused the row itself (a constraint), so retrying cannot help. */
const isConstraintFailure = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "errcode" in error &&
  typeof error.errcode === "number" &&
  // An extended result code keeps the primary code in its low byte.
  error.errcode % PRIMARY_RESULT_CODES === SQLITE_CONSTRAINT;

const write = <TValue>(
  semaphore: Semaphore.Semaphore,
  operation: () => TValue,
) =>
  semaphore.withPermit(
    Effect.try({
      catch: (error) =>
        isConstraintFailure(error)
          ? makeNodeRuntimeError(
              "storage_conflict",
              "The Session stream refused a record.",
            )
          : asNodeRuntimeError(
              error,
              "storage_failed",
              "The Session stream could not be persisted.",
            ),
      try: operation,
    }),
  );

/** The durable lane shares the Node's single writer; reads need no permit. */
export const makeSessionStreamDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): SessionStreamDatabaseOperations => ({
  appendSessionStreamRecords: (records) =>
    write(semaphore, () => appendSessionStreamRecords(database, records)),
  listSessionStreamRecords: (range) =>
    read(() => listSessionStreamRecords(database, range)),
  listSessionStreamTail: (input) =>
    read(() => listSessionStreamTail(database, input)),
  measureSessionStreamRange: (range) =>
    read(() => measureSessionStreamRange(database, range)),
  readSessionStreamHead: (sessionId) =>
    read(() => readSessionStreamHead(database, sessionId)),
  readSessionStreamItemStarts: (sessionId, itemIds) =>
    read(() => readSessionStreamItemStarts(database, sessionId, itemIds)),
  sessionStreamSessionExists: (sessionId) =>
    read(() => sessionStreamSessionExists(database, sessionId)),
  settleDanglingSessionStreams: (input) =>
    write(semaphore, () => settleDanglingSessionStreams(database, input)),
});
