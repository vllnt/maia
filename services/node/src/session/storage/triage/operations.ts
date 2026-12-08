import type { DatabaseSync } from "node:sqlite";

import type {
  SessionReadMarkResult,
  SessionSnoozeClearResult,
  SessionSnoozeSetResult,
  SessionTriage,
} from "@maiaos/protocol";
import { DateTime, Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import { readSessionTriage } from "./read.js";
import {
  clearSessionSnooze,
  markSessionRead,
  setSessionSnooze,
} from "./triage.js";

export type SessionTriageDatabaseOperations = {
  readonly clearSessionSnooze: (
    input: Parameters<typeof clearSessionSnooze>[1],
  ) => Effect.Effect<SessionSnoozeClearResult, NodeRuntimeError>;
  readonly markSessionRead: (
    input: Parameters<typeof markSessionRead>[1],
  ) => Effect.Effect<SessionReadMarkResult, NodeRuntimeError>;
  /** The person's unread mark and snooze of each named Session, at the Node's time. */
  readonly readSessionTriage: (
    actorId: string,
    sessionIds: readonly string[],
  ) => Effect.Effect<ReadonlyMap<string, SessionTriage>, NodeRuntimeError>;
  readonly setSessionSnooze: (
    input: Parameters<typeof setSessionSnooze>[1],
  ) => Effect.Effect<SessionSnoozeSetResult, NodeRuntimeError>;
};

/** Runs `operation` at the Node's time, its failure named by `message`. */
const atNow = <TValue>(
  message: string,
  operation: (now: string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.flatMap(DateTime.now, (now) =>
    Effect.try({
      catch: (error) => asNodeRuntimeError(error, "storage_failed", message),
      try: () => operation(DateTime.formatIso(now)),
    }),
  );

/** A person's read marks and snoozes: writes serialized with every other storage write. */
export const makeSessionTriageDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): SessionTriageDatabaseOperations => {
  const write =
    <TInput, TResult>(
      write: (into: DatabaseSync, input: TInput, at: string) => TResult,
    ) =>
    (input: TInput) =>
      semaphore.withPermit(
        atNow("The Session triage could not be persisted.", (at) =>
          write(database, input, at),
        ),
      );
  return {
    clearSessionSnooze: write(clearSessionSnooze),
    markSessionRead: write(markSessionRead),
    readSessionTriage: (actorId, sessionIds) =>
      atNow("The Session triage could not be read.", (now) =>
        readSessionTriage(database, { actorId, now, sessionIds }),
      ),
    setSessionSnooze: write(setSessionSnooze),
  };
};
