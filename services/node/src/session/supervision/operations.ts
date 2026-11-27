import type { DatabaseSync } from "node:sqlite";

import type {
  LocalNodeRequestPayload,
  SessionRemoteChild,
  SessionSpawnRecordResult,
} from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../../storage/journal/index.js";

import { readRemoteChildren, recordRemoteChild } from "./record.js";

export type SupervisionRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: "session.spawn.record" }
>;

export type SupervisionDatabaseOperations = {
  /** The children a parent this Node holds has on other Nodes, as `session.show` lists them. */
  readonly listRemoteChildren: (
    parentSessionId: string,
  ) => Effect.Effect<readonly SessionRemoteChild[], NodeRuntimeError>;
  /** One record at the Node's single writer lock. */
  readonly recordRemoteChild: (
    actorId: string,
    parameters: SupervisionRequest["parameters"],
  ) => Effect.Effect<SessionSpawnRecordResult, NodeRuntimeError>;
};

/** Child supervision storage over the Node's one connection (D-SPAWN). */
export const makeSupervisionDatabaseOperations = (input: {
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
}): SupervisionDatabaseOperations => ({
  listRemoteChildren: (parentSessionId) =>
    wrapStoreRead(() => readRemoteChildren(input.database, parentSessionId)),
  recordRemoteChild: (actorId, parameters) =>
    wrapStoreWrite(input.semaphore, Effect.void, (now) =>
      recordRemoteChild({ actorId, database: input.database, now }, parameters),
    ),
});

const OPERATOR_ACTOR_ID = "actor_local_user";

/**
 * Precondition: the transport authenticated the caller. The client that
 * supervises a child on another Node, for a person or a bot, records it; an
 * Invocation attachment never does, so an agent cannot clear an orphan.
 */
export const executeSupervisionRequest = (
  database: Pick<SupervisionDatabaseOperations, "recordRemoteChild">,
  request: SupervisionRequest,
  invocationCredential?: Uint8Array,
): Effect.Effect<SessionSpawnRecordResult, NodeRuntimeError> =>
  invocationCredential === undefined
    ? database.recordRemoteChild(OPERATOR_ACTOR_ID, request.parameters)
    : Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "An Invocation attachment does not record children on other Nodes.",
        ),
      );
