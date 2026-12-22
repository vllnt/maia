import type { DatabaseSync } from "node:sqlite";

import type { PortLease, PortLeaseListParameters } from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../../storage/journal/index.js";

import {
  type PortLeaseActor,
  portLeaseCommandIdentity,
  type PortLeaseMutationRequest,
  type PortLeaseResult,
} from "./contract.js";
import {
  expirePortLeases,
  reconcilePortLeaseOwners,
  releaseEndedSessionPortLeases,
  releaseEndedSessionsPortLeases,
} from "./endings.js";
import {
  acquirePortLease,
  type PortLeaseGrant,
  releasePortLease,
  renewPortLease,
  replayPortLeaseMutation,
  requireLiveOwner,
} from "./mutations.js";
import {
  heldPorts,
  listActivePortLeases,
  listSessionPortLeases,
} from "./records.js";

/** Durable lease authority over the Node database, serialized with every write. */
export type PortLeaseStore = {
  readonly checkOwner: (
    owner: PortLease["owner"],
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly expire: Effect.Effect<number, NodeRuntimeError>;
  readonly heldPorts: Effect.Effect<ReadonlySet<number>, NodeRuntimeError>;
  readonly list: (
    input: PortLeaseListParameters,
  ) => Effect.Effect<
    { readonly items: readonly PortLease[]; readonly nextCursor?: string },
    NodeRuntimeError
  >;
  /** Commits one command; a grant carries the ports a new lease holds. */
  readonly mutate: (input: {
    readonly actor: PortLeaseActor;
    readonly grant?: PortLeaseGrant;
    readonly request: PortLeaseMutationRequest;
    readonly ttlMilliseconds: number;
  }) => Effect.Effect<PortLeaseResult, NodeRuntimeError>;
  readonly reconcileOwners: Effect.Effect<number, NodeRuntimeError>;
  readonly releaseEndedSession: (
    sessionId: string,
  ) => Effect.Effect<number, NodeRuntimeError>;
  readonly releaseEndedSessions: (
    liveSessions: ReadonlySet<string>,
  ) => Effect.Effect<number, NodeRuntimeError>;
  readonly replay: (
    actor: PortLeaseActor,
    request: PortLeaseMutationRequest,
  ) => Effect.Effect<PortLeaseResult | undefined, NodeRuntimeError>;
  readonly sessionPorts: (
    sessionId: string,
  ) => Effect.Effect<readonly number[], NodeRuntimeError>;
};

type StoreInput = {
  readonly database: DatabaseSync;
  /** Instance id of this Node run, recorded on every lease it grants. */
  readonly nodeEpoch: string;
  readonly semaphore: Semaphore.Semaphore;
};

const write = <TValue>(
  input: StoreInput,
  operation: (now: string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  wrapStoreWrite(input.semaphore, Effect.void, operation);

const missingGrant = (): never => {
  throw new TypeError("A port lease grant needs its granted ports.");
};

const mutateWith = (
  input: StoreInput,
  mutation: Parameters<PortLeaseStore["mutate"]>[0],
): Effect.Effect<PortLeaseResult, NodeRuntimeError> =>
  write(input, (now) => {
    const { actor, grant, request, ttlMilliseconds } = mutation;
    const { database, nodeEpoch } = input;
    const identity = portLeaseCommandIdentity(actor.actorId, request);
    const context = {
      database,
      identity,
      nodeEpoch,
      now,
      ...(actor.sessionId === undefined
        ? {}
        : { sessionOwner: actor.sessionId }),
      ttlMilliseconds,
    };
    const replayed = replayPortLeaseMutation(database, identity, request);
    if (replayed !== undefined) return replayed;
    if (request.method === "port.lease.renew")
      return renewPortLease(context, request);
    if (request.method === "port.lease.release")
      return releasePortLease(context, request);
    return acquirePortLease(context, request, grant ?? missingGrant());
  });

const reads = (
  input: StoreInput,
): Pick<
  PortLeaseStore,
  "checkOwner" | "heldPorts" | "list" | "replay" | "sessionPorts"
> => ({
  checkOwner: (owner) =>
    wrapStoreRead(() => {
      requireLiveOwner(input.database, owner);
    }),
  heldPorts: wrapStoreRead(() => heldPorts(input.database)),
  list: (parameters) =>
    wrapStoreRead(() => listActivePortLeases(input.database, parameters)),
  replay: (actor, request) =>
    wrapStoreRead(() =>
      replayPortLeaseMutation(
        input.database,
        portLeaseCommandIdentity(actor.actorId, request),
        request,
      ),
    ),
  sessionPorts: (sessionId) =>
    wrapStoreRead(() =>
      listSessionPortLeases(input.database, sessionId).flatMap(
        (stored) => stored.lease.ports,
      ),
    ),
});

export const makePortLeaseStore = (input: StoreInput): PortLeaseStore => ({
  ...reads(input),
  expire: write(input, (now) => expirePortLeases(input.database, now)),
  mutate: (mutation) => mutateWith(input, mutation),
  reconcileOwners: write(input, (now) =>
    reconcilePortLeaseOwners(input.database, now),
  ),
  releaseEndedSession: (sessionId) =>
    write(input, (now) =>
      releaseEndedSessionPortLeases(input.database, sessionId, now),
    ),
  releaseEndedSessions: (liveSessions) =>
    write(input, (now) =>
      releaseEndedSessionsPortLeases(input.database, liveSessions, now),
    ),
});
