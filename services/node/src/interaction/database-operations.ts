import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors.js";
import { wrapStoreWrite } from "../storage/journal/store-effect.js";

import type { InteractionRequest, InteractionResult } from "./contract.js";
import { executeInteractionStoreRequest } from "./store.js";

export type InteractionDatabaseOperations = {
  readonly executeInteractionRequest: (
    actorId: string,
    request: InteractionRequest,
  ) => Effect.Effect<InteractionResult, NodeRuntimeError>;
};
const newInteractionId = () =>
  `interaction_${randomUUID().replaceAll("-", "")}`;
export const makeInteractionDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  makeId: () => string = newInteractionId,
): InteractionDatabaseOperations => ({
  executeInteractionRequest: (actorId, request) =>
    // This existing wrapper supplies serialization and the Effect clock to reads
    // as well as writes; the read handlers themselves never mutate SQLite.
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      executeInteractionStoreRequest(
        { actorId, database, newInteractionId: makeId, now },
        request,
      ),
    ),
});
