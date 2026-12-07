import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { wrapStoreWriteAtLock } from "../storage/journal/index.js";

import type { McpServersRequest, McpServersResult } from "./contract.js";
import { executeMcpServersStoreRequest } from "./store.js";

export type McpServersDatabaseOperations = {
  readonly executeMcpServersRequest: (
    actorId: string,
    request: McpServersRequest,
  ) => Effect.Effect<McpServersResult, NodeRuntimeError>;
};

/**
 * MCP server requests share the Node's single writer, so a read sees each
 * committed change. Each Node holds one wrapper: a second would mint its own
 * proof key and retire this one's proofs.
 */
export const makeMcpServersDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): McpServersDatabaseOperations => {
  const proofKey = randomBytes(32);
  return {
    executeMcpServersRequest: (actorId, request) =>
      wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
        executeMcpServersStoreRequest(
          { actorId, database, proofKey, sampleNow },
          request,
        ),
      ),
  };
};

export type McpServersRequestServices = {
  readonly database: McpServersDatabaseOperations;
  readonly profile: string;
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "MCP servers require an authenticated operator without an Invocation attachment.",
  );

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. Every MCP server operation needs that operator; an attached
 * principal is never upgraded. The registry decides what each Session's
 * harness may launch, so an agent never edits it.
 */
export const executeMcpServersRequest = Effect.fn("McpServers.executeRequest")(
  function* (
    services: McpServersRequestServices,
    request: McpServersRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<McpServersResult, NodeRuntimeError> {
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(services.profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    return yield* services.database.executeMcpServersRequest(
      client.actorId,
      request,
    );
  },
);
