import type { DatabaseSync } from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import type { SessionRole } from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";

import { sessionPageCaller } from "./caller.js";
import * as memory from "./memory.js";
import { readSessionOperatorProfile } from "./profile.js";
import { executeProjectPageStoreRequest } from "./store.js";
import type {
  ProjectPageCaller,
  ProjectPageRequest,
  ProjectPageResult,
} from "./stored/index.js";
import { sessionRecordOf } from "./stored/index.js";

/** What the Session credential proves: its actor, Project, role and id. */
export type ProjectPageSessionPrincipal = {
  readonly actorId: string;
  readonly projectId: string;
  readonly role: SessionRole;
  readonly sessionId: string;
};

type SessionOp<T> = (id: string) => Effect.Effect<T, NodeRuntimeError>;

export type ProjectPageDatabaseOperations = {
  readonly ensureSessionAgentMemoryPage: SessionOp<boolean>;
  /** One request at the Node's single writer lock, so a read sees whole revisions. */
  readonly executeProjectPageRequest: (
    caller: ProjectPageCaller,
    request: ProjectPageRequest,
  ) => Effect.Effect<ProjectPageResult, NodeRuntimeError>;
  /**
   * One request as a Session, under the same lock: the Node reads the Agent
   * the Session started from and its parent chain from its own records.
   */
  readonly executeSessionPageRequest: (
    session: ProjectPageSessionPrincipal,
    request: ProjectPageRequest,
  ) => Effect.Effect<ProjectPageResult, NodeRuntimeError>;
  readonly readSessionAgentMemory: SessionOp<
    ReturnType<typeof memory.readSessionAgentMemory>
  >;
  readonly readSessionOperatorProfile: SessionOp<
    ReturnType<typeof readSessionOperatorProfile>
  >;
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

/** One request under the writer lock, with the caller read inside it. */
const executeUnderLock =
  ({ database, makeId = newIdSuffix, semaphore }: ProjectPageDatabaseInput) =>
  (callerOf: () => ProjectPageCaller, request: ProjectPageRequest) =>
    Effect.gen(function* () {
      const newPageId =
        request.method === "project.page.create"
          ? { newPageId: `page_${yield* makeId}` }
          : {};
      return yield* wrapStoreWrite(semaphore, Effect.void, (now) =>
        executeProjectPageStoreRequest(
          { caller: callerOf(), database, now, ...newPageId },
          request,
        ),
      );
    });

/** Project Pages over the Node's one connection. */
export const makeProjectPageDatabaseOperations = (
  input: ProjectPageDatabaseInput,
): ProjectPageDatabaseOperations => {
  const execute = executeUnderLock(input);
  return {
    ensureSessionAgentMemoryPage: (id) =>
      wrapStoreWrite(input.semaphore, Effect.void, (now) =>
        memory.ensureSessionAgentMemoryPage(input.database, id, now),
      ),
    executeProjectPageRequest: (caller, request) =>
      execute(() => caller, request),
    executeSessionPageRequest: (session, request) =>
      execute(
        () =>
          sessionPageCaller({
            ...session,
            ...sessionRecordOf(input.database, session.sessionId),
          }),
        request,
      ),
    readSessionAgentMemory: (id) =>
      wrapStoreRead(() => memory.readSessionAgentMemory(input.database, id)),
    readSessionOperatorProfile: (id) =>
      wrapStoreRead(() => readSessionOperatorProfile(input.database, id)),
  };
};
