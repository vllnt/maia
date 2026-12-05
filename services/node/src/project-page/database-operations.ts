import type { DatabaseSync } from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import { Effect, type Semaphore } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreWrite } from "../storage/journal/index.js";

import { executeProjectPageStoreRequest } from "./store.js";
import type {
  ProjectPageCaller,
  ProjectPageRequest,
  ProjectPageResult,
} from "./stored/index.js";

export type ProjectPageDatabaseOperations = {
  /** One request at the Node's single writer lock, so a read sees whole revisions. */
  readonly executeProjectPageRequest: (
    caller: ProjectPageCaller,
    request: ProjectPageRequest,
  ) => Effect.Effect<ProjectPageResult, NodeRuntimeError>;
};

export type ProjectPageDatabaseInput = {
  readonly database: DatabaseSync;
  /** The unique part of a new Page's id; tests fix it. */
  readonly makeId?: Effect.Effect<string>;
  readonly semaphore: Semaphore.Semaphore;
};

const newIdSuffix = Effect.gen(function* () {
  const crypto = yield* SecureRandom.SecureRandom;
  return (yield* Effect.orDie(crypto.uuidV4())).replaceAll("-", "");
}).pipe(Effect.provide(NodeCrypto.layer));

/** Project Pages over the Node's one connection. */
export const makeProjectPageDatabaseOperations = ({
  database,
  makeId = newIdSuffix,
  semaphore,
}: ProjectPageDatabaseInput): ProjectPageDatabaseOperations => ({
  executeProjectPageRequest: (caller, request) =>
    Effect.gen(function* () {
      const newPageId =
        request.method === "project.page.create"
          ? { newPageId: `page_${yield* makeId}` }
          : {};
      return yield* wrapStoreWrite(semaphore, Effect.void, (now) =>
        executeProjectPageStoreRequest(
          { caller, database, now, ...newPageId },
          request,
        ),
      );
    }),
});
