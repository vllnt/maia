import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import { wrapStoreWrite } from "../storage/journal/index.js";

import type { HoldSessionFence } from "./preview.js";
import type { HoldDatabaseOperations } from "./request/index.js";
import { executeHoldStoreRequest } from "./store.js";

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
