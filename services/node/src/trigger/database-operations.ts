import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import type { TriggerRequest, TriggerResult } from "./contract.js";
import {
  cancelTriggers,
  createTrigger,
  expireTriggers,
  fireDueTimeTriggers,
  listTriggerFires,
  listTriggers,
  pruneEndedTriggers,
  requireTrigger,
  type TriggerCommandContext,
} from "./storage/index.js";

/** What one clock pass did. */
export type TriggerClockPass = {
  readonly expired: number;
  readonly fired: number;
};

export type TriggerDatabaseOperations = {
  /** A person's trigger request; changes run at the Node's single writer lock. */
  readonly executeTriggerRequest: (
    actorId: string,
    request: TriggerRequest,
  ) => Effect.Effect<TriggerResult, NodeRuntimeError>;
  /** Deletes the triggers that ended over a week ago, with their fires. */
  readonly pruneEndedTriggers: () => Effect.Effect<number, NodeRuntimeError>;
  /** Fires the `time` triggers due now, then expires the triggers past their expiry, in one transaction. */
  readonly runTriggerClock: () => Effect.Effect<
    TriggerClockPass,
    NodeRuntimeError
  >;
};

type TriggerStore = {
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
};

/** One trigger request against the store: changes under the write semaphore, reads beside it. */
const executeRequest = (
  { database, semaphore }: TriggerStore,
  actorId: string,
  request: TriggerRequest,
): Effect.Effect<TriggerResult, NodeRuntimeError> => {
  const write = (change: (context: TriggerCommandContext) => TriggerResult) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      change({ actorId, database, now, origin: "person" }),
    );
  switch (request.method) {
    case "trigger.cancel":
      return write((context) => cancelTriggers(context, request.parameters));
    case "trigger.create":
      return write((context) => createTrigger(context, request.parameters));
    case "trigger.list":
      return wrapStoreRead(() => ({
        items: listTriggers(database, request.parameters),
        method: request.method,
      }));
    case "trigger.show":
      return wrapStoreRead(() => ({
        fires: listTriggerFires(database, request.parameters.triggerId),
        method: request.method,
        trigger: requireTrigger(database, request.parameters.triggerId),
      }));
  }
};

/** Trigger storage over the Node's one connection. */
export const makeTriggerDatabaseOperations = (
  store: TriggerStore,
): TriggerDatabaseOperations => {
  const { database, semaphore } = store;
  return {
    executeTriggerRequest: (actorId, request) =>
      executeRequest(store, actorId, request),
    pruneEndedTriggers: () =>
      wrapStoreWrite(semaphore, Effect.void, (now) =>
        inImmediateTransaction(database, () =>
          pruneEndedTriggers(database, now),
        ),
      ),
    runTriggerClock: () =>
      wrapStoreWrite(semaphore, Effect.void, (now) =>
        inImmediateTransaction(database, () => ({
          expired: expireTriggers(database, now),
          fired: fireDueTimeTriggers(database, now),
        })),
      ),
  };
};
