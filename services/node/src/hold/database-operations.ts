import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors.js";
import { wrapStoreWrite } from "../storage/journal/store-effect.js";

import type { HoldRequest, HoldResult } from "./contract.js";
import type { HoldSessionFence } from "./preview.js";
import { executeHoldStoreRequest } from "./store.js";

export type HoldDatabaseOperations = {
  readonly executeHoldRequest: (
    actorId: string,
    request: HoldRequest,
  ) => Effect.Effect<HoldResult, NodeRuntimeError>;
};

/** Hold writes share the Node's single writer, so admission sees each committed hold. */
export const makeHoldDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  fence: HoldSessionFence,
): HoldDatabaseOperations => ({
  executeHoldRequest: (actorId, request) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      executeHoldStoreRequest({ actorId, database, fence, now }, request),
    ),
});
