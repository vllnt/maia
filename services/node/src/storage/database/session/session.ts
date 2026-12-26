import type { Semaphore } from "effect";

import type { SqliteDatabase } from "../open/index.js";

import {
  makeSessionActivationOperations,
  type SessionActivationOperations,
} from "./activation.js";
import {
  makeSessionLedgerOperations,
  type SessionLedgerOperations,
  type SessionSettings,
} from "./ledger.js";
import {
  makeSessionTurnLifecycleOperations,
  makeTurnQueueOperations,
  type SessionTurnLifecycleOperations,
  type TurnQueueOperations,
} from "./turn-lifecycle.js";

type SessionOperations = SessionActivationOperations &
  SessionLedgerOperations &
  SessionTurnLifecycleOperations &
  TurnQueueOperations;

export const makeSessionOperations = (
  database: SqliteDatabase,
  semaphore: Semaphore.Semaphore,
  settings: SessionSettings,
): SessionOperations => ({
  ...makeSessionActivationOperations(database, semaphore),
  ...makeSessionLedgerOperations(database, semaphore, settings),
  ...makeSessionTurnLifecycleOperations(database, semaphore),
  ...makeTurnQueueOperations(database, semaphore),
});
