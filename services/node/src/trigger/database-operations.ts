import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { TriggerCancelResult, TriggerOrigin } from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import type { TriggerRequest, TriggerResult } from "./contract.js";
import {
  assignTriggerWakeBatches,
  findTriggerWakeTurn,
  listPendingTriggerWakes,
  reviveUnreadTriggerWakes,
  settleTriggerWake,
  type TriggerWakeStore,
} from "./sender/index.js";
import {
  cancelTriggers,
  createTrigger,
  expireTriggers,
  fireDueTimeTriggers,
  listTriggerFires,
  listTriggers,
  pruneEndedTriggers,
  readTrigger,
  replayCancel,
  requireTrigger,
  type TriggerCommandContext,
} from "./storage/index.js";

/** What one clock pass did. */
export type TriggerClockPass = {
  readonly expired: number;
  readonly fired: number;
};

type CancelRequest = Extract<
  TriggerRequest,
  { readonly method: "trigger.cancel" }
>;

export type TriggerDatabaseOperations = TriggerWakeStore & {
  /** A trigger request as `actorId`; a create arms with `origin`. Changes run at the Node's single writer lock. */
  readonly executeTriggerRequest: (
    actorId: string,
    request: TriggerRequest,
    origin: TriggerOrigin,
  ) => Effect.Effect<TriggerResult, NodeRuntimeError>;
  /** Deletes the triggers that ended over a week ago, with their fires. */
  readonly pruneEndedTriggers: () => Effect.Effect<number, NodeRuntimeError>;
  /** The Session each trigger wakes, in order; none for an ID this Node does not hold. */
  readonly readTriggerSessions: (
    triggerIds: readonly string[],
  ) => Effect.Effect<readonly (string | undefined)[], NodeRuntimeError>;
  /** The first result of a cancel `actorId` already ran under its command ID; none for a new one. */
  readonly replayTriggerCancel: (
    actorId: string,
    request: CancelRequest,
  ) => Effect.Effect<TriggerCancelResult | undefined, NodeRuntimeError>;
  /** Fires the `time` triggers due now, then expires the triggers past their expiry, in one transaction. */
  readonly runTriggerClock: () => Effect.Effect<
    TriggerClockPass,
    NodeRuntimeError
  >;
};

type TriggerStore = {
  readonly database: DatabaseSync;
  /** What makes a wake batch's key unguessable: 64 random bits unless a test gives its own. */
  readonly nonce?: () => string;
  readonly semaphore: Semaphore.Semaphore;
};

const randomNonce = (): string => randomBytes(8).toString("hex");

/** One trigger request against the store: changes under the write semaphore, reads beside it. */
const executeRequest = (
  { database, semaphore }: TriggerStore,
  actor: { readonly actorId: string; readonly origin: TriggerOrigin },
  request: TriggerRequest,
): Effect.Effect<TriggerResult, NodeRuntimeError> => {
  const write = (change: (context: TriggerCommandContext) => TriggerResult) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      change({ ...actor, database, now }),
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

/** One change at the Node's single writer lock, in an immediate transaction. */
const writeWith =
  ({ database, semaphore }: TriggerStore) =>
  <TValue>(change: (now: string) => TValue) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      inImmediateTransaction(database, () => change(now)),
    );

/** The sender's wakes: revived, batched and listed in one write, matched to a turn, and settled. */
const wakeOperations = (store: TriggerStore): TriggerWakeStore => {
  const { database, nonce = randomNonce } = store;
  const write = writeWith(store);
  return {
    currentTriggerWake: ({ batchKey }) =>
      wrapStoreRead(() => listPendingTriggerWakes(database, batchKey)[0]),
    findTriggerWakeTurn: (wake) =>
      wrapStoreRead(() => findTriggerWakeTurn(database, wake)),
    nextTriggerWakes: () =>
      write((now) => {
        reviveUnreadTriggerWakes(database, now);
        assignTriggerWakeBatches(database, nonce);
        return listPendingTriggerWakes(database);
      }),
    settleTriggerWake: ({ batchKey, rowIds }, outcome) =>
      write((recordedAt) => {
        settleTriggerWake(database, { batchKey, outcome, recordedAt, rowIds });
      }),
  };
};

/** Trigger storage over the Node's one connection. */
export const makeTriggerDatabaseOperations = (
  store: TriggerStore,
): TriggerDatabaseOperations => {
  const { database } = store;
  const write = writeWith(store);
  return {
    ...wakeOperations(store),
    executeTriggerRequest: (actorId, request, origin) =>
      executeRequest(store, { actorId, origin }, request),
    pruneEndedTriggers: () => write((now) => pruneEndedTriggers(database, now)),
    readTriggerSessions: (triggerIds) =>
      wrapStoreRead(() =>
        triggerIds.map(
          (triggerId) => readTrigger(database, triggerId)?.sessionId,
        ),
      ),
    replayTriggerCancel: (actorId, request) =>
      wrapStoreRead(() => replayCancel(database, actorId, request.parameters)),
    runTriggerClock: () =>
      write((now) => ({
        expired: expireTriggers(database, now),
        fired: fireDueTimeTriggers(database, now),
      })),
  };
};
