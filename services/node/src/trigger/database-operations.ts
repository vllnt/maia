import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { TriggerCancelResult, TriggerOrigin } from "@maiaos/protocol";
import { Clock, Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import type { TriggerRequest, TriggerResult } from "./contract.js";
import {
  claimTriggerWake,
  findTriggerWakeTurn,
  listTriggerWakeSessions,
  releaseTriggerWake,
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
  type PullRequestTargetCheck,
  readTrigger,
  replayCancel,
  requireTrigger,
  TRIGGER_CANCELLED_CODE,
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
  /** Who armed each trigger and the Session it wakes, in order; none for an ID this Node does not hold. */
  readonly readTriggerOwners: (
    triggerIds: readonly string[],
  ) => Effect.Effect<
    readonly (TriggerOwnerRecord | undefined)[],
    NodeRuntimeError
  >;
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

/** Who armed a trigger, as what, and the Session it wakes. */
export type TriggerOwnerRecord = {
  readonly createdBy: string;
  readonly origin: TriggerOrigin;
  readonly sessionId: string;
};

type TriggerStore = {
  readonly database: DatabaseSync;
  /** What makes a wake batch's key unguessable: 64 random bits unless a test gives its own. */
  readonly nonce?: () => string;
  /** Whether a Session may arm a `pull_request` trigger on a link; without it the Node refuses each. */
  readonly requirePullRequestTarget?: PullRequestTargetCheck;
  readonly semaphore: Semaphore.Semaphore;
};

const randomNonce = (): string => randomBytes(8).toString("hex");

/** Who armed a trigger and the Session it wakes; none for an ID this Node does not hold. */
const ownerOf = (
  database: DatabaseSync,
  triggerId: string,
): TriggerOwnerRecord | undefined => {
  const trigger = readTrigger(database, triggerId);
  if (trigger === undefined) return;
  const { createdBy, origin, sessionId } = trigger;
  return { createdBy, origin, sessionId };
};

/** The Sessions with a wake to send at the clock's now; see `listTriggerWakeSessions`. */
const wakeSessionsOf =
  (database: DatabaseSync): TriggerWakeStore["listTriggerWakeSessions"] =>
  ({ after, limit }) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      wrapStoreRead(() =>
        listTriggerWakeSessions(database, {
          after,
          limit,
          now: new Date(now).toISOString(),
        }),
      ),
    );

/** One trigger request against the store: changes under the write semaphore, reads beside it. */
const executeRequest = (
  { database, requirePullRequestTarget, semaphore }: TriggerStore,
  actor: { readonly actorId: string; readonly origin: TriggerOrigin },
  request: TriggerRequest,
): Effect.Effect<TriggerResult, NodeRuntimeError> => {
  const port =
    requirePullRequestTarget === undefined ? {} : { requirePullRequestTarget };
  const write = (change: (context: TriggerCommandContext) => TriggerResult) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      change({ ...actor, ...port, database, now }),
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

/** The sender's wakes: Sessions listed, a batch claimed right before its send, matched to a turn, and settled or released. */
const wakeOperations = (store: TriggerStore): TriggerWakeStore => {
  const { database, nonce = randomNonce } = store;
  const write = writeWith(store);
  return {
    claimTriggerWake: (sessionId) =>
      write((now) => claimTriggerWake(database, { nonce, now, sessionId })),
    findTriggerWakeTurn: (wake) =>
      wrapStoreRead(() => findTriggerWakeTurn(database, wake)),
    listTriggerWakeSessions: wakeSessionsOf(database),
    releaseTriggerWake: ({ batchKey }) =>
      write((recordedAt) => {
        releaseTriggerWake(database, {
          batchKey,
          cancelledCode: TRIGGER_CANCELLED_CODE,
          recordedAt,
        });
      }),
    settleTriggerWake: ({ batchKey }, outcome) =>
      write((recordedAt) => {
        settleTriggerWake(database, { batchKey, outcome, recordedAt });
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
    readTriggerOwners: (triggerIds) =>
      wrapStoreRead(() =>
        triggerIds.map((triggerId) => ownerOf(database, triggerId)),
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
