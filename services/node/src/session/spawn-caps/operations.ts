import type { DatabaseSync } from "node:sqlite";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { readSessionLineage } from "../../session-guard/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../../storage/journal/index.js";
import type { PreviewProofs } from "../preview-proof/index.js";

import {
  capsAdmitChildAt,
  readSpawnCaps,
  readSpawnChildren,
  readSpawnDepth,
  requireSessionChildCaps,
  requireSpawnCaps,
  type SpawnClaim,
} from "./caps.js";
import { confirmSpawnCaps, previewSpawnCaps } from "./change.js";

export type SpawnCapsRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `session.spawn-caps.${string}` }
>;
type SpawnCapsResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `session.spawn-caps.${string}` }
>;

export type SpawnCapsDatabaseOperations = {
  /**
   * Reads whether the spawn depth cap admits a child of this Session now:
   * the Node shows child-creation tools to no Session the cap would refuse.
   * The create transaction decides.
   */
  readonly capsAdmitChildOf: (
    sessionId: string,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
  /** Reads whether the caps admit one more child a Session's credential creates under `parentSessionId` now; the create transaction decides. */
  readonly checkSessionChildCaps: (
    parentSessionId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Reads whether the caps admit one more child of the claimed parent now; the create transaction decides. */
  readonly checkSpawnCaps: (
    claim: SpawnClaim,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Operator requests; a change runs at the Node's single writer lock. */
  readonly executeSpawnCapsRequest: (
    actorId: string,
    request: SpawnCapsRequest,
  ) => Effect.Effect<SpawnCapsResult, NodeRuntimeError>;
};

export type SpawnCapsDatabaseInput = {
  readonly database: DatabaseSync;
  /** The Node's one set of preview proofs, which the Session previews share. */
  readonly previewProofs: PreviewProofs;
  readonly semaphore: Semaphore.Semaphore;
};

const show = (
  database: DatabaseSync,
  sessionId: string | undefined,
): SpawnCapsResult => {
  const caps = readSpawnCaps(database);
  if (sessionId === undefined)
    return { caps, method: "session.spawn-caps.show" };
  const depth = readSpawnDepth(database, sessionId);
  return {
    caps,
    method: "session.spawn-caps.show",
    standing: {
      children: readSpawnChildren(database, sessionId),
      ...(depth === undefined
        ? {}
        : { depth, role: readSessionLineage(database, sessionId).role }),
      sessionId,
    },
  };
};

/** Spawn caps storage over the Node's one connection. */
export const makeSpawnCapsDatabaseOperations = ({
  database,
  previewProofs,
  semaphore,
}: SpawnCapsDatabaseInput): SpawnCapsDatabaseOperations => ({
  capsAdmitChildOf: (sessionId) =>
    wrapStoreRead(() =>
      capsAdmitChildAt(database, readSpawnDepth(database, sessionId) ?? 0),
    ),
  checkSessionChildCaps: (parentSessionId) =>
    wrapStoreRead(() => {
      requireSessionChildCaps(database, parentSessionId);
    }),
  checkSpawnCaps: (claim) =>
    wrapStoreRead(() => {
      requireSpawnCaps(database, claim);
    }),
  executeSpawnCapsRequest: (actorId, request) => {
    if (request.method === "session.spawn-caps.show")
      return wrapStoreRead(() => show(database, request.parameters.sessionId));
    return wrapStoreWrite(semaphore, Effect.void, (now) => {
      const context = { actorId, database, now, previewProofs };
      return request.method === "session.spawn-caps.preview"
        ? previewSpawnCaps(context, request.parameters)
        : confirmSpawnCaps(context, request.parameters);
    });
  },
});

const OPERATOR_ACTOR_ID = "actor_local_user";

/**
 * Precondition: the transport authenticated the operator, a person. An
 * Invocation attachment may read the caps but never changes them: an agent
 * never raises the bound it runs under.
 */
export const executeSpawnCapsRequest = (
  database: Pick<SpawnCapsDatabaseOperations, "executeSpawnCapsRequest">,
  request: SpawnCapsRequest,
  invocationCredential?: Uint8Array,
): Effect.Effect<SpawnCapsResult, NodeRuntimeError> =>
  invocationCredential !== undefined &&
  request.method !== "session.spawn-caps.show"
    ? Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "Only a person changes the spawn caps, without an Invocation attachment.",
        ),
      )
    : database.executeSpawnCapsRequest(OPERATOR_ACTOR_ID, request);
