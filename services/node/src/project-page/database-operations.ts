import type { DatabaseSync } from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import {
  projectPageArchiveParametersSchema,
  projectPageCreateParametersSchema,
  projectPageMoveParametersSchema,
  projectPagePatchParametersSchema,
  projectPageRestoreParametersSchema,
  type RuntimeSchema,
  type SessionRole,
} from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { kernelCall, type KernelOperation } from "../kernel/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";
import {
  wrapStoreRead,
  wrapStoreWrite,
  wrapStoreWriteAtLock,
} from "../storage/journal/index.js";
import { storeConnection } from "../storage/transaction/index.js";

import { sessionPageCaller } from "./home/index.js";
import {
  decodeProjectPageRequest,
  executeProjectPageStoreRequest,
  projectPageStoreError,
} from "./home/index.js";
import * as memory from "./memory.js";
import { readSessionOperatorProfile } from "./profile.js";
import {
  isProjectPageRead,
  type ProjectPageCaller,
  type ProjectPageRequest,
  type ProjectPageResult,
  type ProjectPageStoreContext,
} from "./stored/index.js";
import { sessionRecordOf } from "./stored/index.js";
import {
  applyPageWrite,
  type ProjectPageWriteRequest,
  replayPageWrite,
} from "./write/index.js";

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
  /** One request at the Node's single writer lock, so a read sees whole revisions; a write runs through the kernel. */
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

/** The caller, read at the writer lock: a Session's Agent and parents come from the Node's records. */
type CallerAtLock = () => ProjectPageCaller;

type PageWrite<TMethod extends ProjectPageWriteRequest["method"]> = Extract<
  ProjectPageWriteRequest,
  { readonly method: TMethod }
>;

/** One Page write as the kernel runs it. */
type PageKernelOperation<TMethod extends ProjectPageWriteRequest["method"]> =
  KernelOperation<
    CallerAtLock,
    PageWrite<TMethod>["parameters"],
    ProjectPageResult
  >;

type PageKernel = {
  readonly [
    TMethod in ProjectPageWriteRequest["method"]
  ]: PageKernelOperation<TMethod>;
};

/** How the kernel runs one write: its strict schema and the request it rebuilds from the decoded parameters. */
type WriteOf<TMethod extends ProjectPageWriteRequest["method"]> = {
  readonly method: TMethod;
  readonly parameters: RuntimeSchema<PageWrite<TMethod>["parameters"]>;
  readonly request: (
    parameters: PageWrite<TMethod>["parameters"],
  ) => PageWrite<TMethod>;
};

/**
 * The caller, the replay and the change share one immediate transaction,
 * whose clock reads after the writer lock.
 */
const inWriteTransaction = <TValue>(
  { database, semaphore }: ProjectPageDatabaseInput,
  context: (now: string) => ProjectPageStoreContext,
  body: (context: ProjectPageStoreContext) => TValue,
) =>
  wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) => {
    try {
      return storeConnection(database).inImmediateTransaction(() =>
        body(context(sampleNow())),
      );
    } catch (error) {
      throw projectPageStoreError(error);
    }
  });

/** The store checks who may write, so the kernel authorizes nothing ahead; a create mints its Page id before the lock. */
const operationWith = <TMethod extends ProjectPageWriteRequest["method"]>(
  input: ProjectPageDatabaseInput,
  { method, parameters, request }: WriteOf<TMethod>,
): PageKernelOperation<TMethod> => ({
  authorize: () => Effect.void,
  method,
  parameters,
  transact: (callerAtLock, body) =>
    Effect.gen(function* () {
      const newPageId =
        method === "project.page.create"
          ? { newPageId: `page_${yield* input.makeId ?? newIdSuffix}` }
          : {};
      const contextAt = (now: string) => ({
        caller: callerAtLock(),
        database: input.database,
        now,
        store: storeConnection(input.database),
        ...newPageId,
      });
      return yield* inWriteTransaction(input, contextAt, (context) =>
        body({
          apply: (decoded) => applyPageWrite(context, request(decoded)),
          replay: (decoded) => replayPageWrite(context, request(decoded)),
        }),
      );
    }),
});

const kernelWith = (input: ProjectPageDatabaseInput): PageKernel => ({
  ["project.page.archive"]: operationWith(input, {
    method: "project.page.archive",
    parameters: projectPageArchiveParametersSchema,
    request: (parameters) => ({ method: "project.page.archive", parameters }),
  }),
  ["project.page.create"]: operationWith(input, {
    method: "project.page.create",
    parameters: projectPageCreateParametersSchema,
    request: (parameters) => ({ method: "project.page.create", parameters }),
  }),
  ["project.page.move"]: operationWith(input, {
    method: "project.page.move",
    parameters: projectPageMoveParametersSchema,
    request: (parameters) => ({ method: "project.page.move", parameters }),
  }),
  ["project.page.patch"]: operationWith(input, {
    method: "project.page.patch",
    parameters: projectPagePatchParametersSchema,
    request: (parameters) => ({ method: "project.page.patch", parameters }),
  }),
  ["project.page.restore"]: operationWith(input, {
    method: "project.page.restore",
    parameters: projectPageRestoreParametersSchema,
    request: (parameters) => ({ method: "project.page.restore", parameters }),
  }),
});

/** Runs a decoded write through the kernel for the caller read at the lock. */
const callKernel = (
  kernel: PageKernel,
  callerAtLock: CallerAtLock,
  request: ProjectPageWriteRequest,
): Effect.Effect<ProjectPageResult, NodeRuntimeError> => {
  const call = {
    authenticate: Effect.succeed(callerAtLock),
    input: request.parameters,
  };
  switch (request.method) {
    case "project.page.archive":
      return kernelCall(kernel["project.page.archive"], call);
    case "project.page.create":
      return kernelCall(kernel["project.page.create"], call);
    case "project.page.move":
      return kernelCall(kernel["project.page.move"], call);
    case "project.page.patch":
      return kernelCall(kernel["project.page.patch"], call);
    case "project.page.restore":
      return kernelCall(kernel["project.page.restore"], call);
  }
};

/**
 * The whole request decodes before the writer lock. A read keeps the store
 * path at the lock; a write runs through the kernel.
 */
const executeWith =
  (input: ProjectPageDatabaseInput, kernel: PageKernel) =>
  (callerAtLock: CallerAtLock, raw: ProjectPageRequest) =>
    Effect.flatMap(
      Effect.try({
        catch: projectPageStoreError,
        try: () => decodeProjectPageRequest(raw),
      }),
      (request) =>
        isProjectPageRead(request)
          ? wrapStoreWrite(input.semaphore, Effect.void, (now) =>
              executeProjectPageStoreRequest(
                {
                  caller: callerAtLock(),
                  database: input.database,
                  now,
                  store: storeConnection(input.database),
                },
                request,
              ),
            )
          : callKernel(kernel, callerAtLock, request),
    );

/** Project Pages over the Node's one connection. */
export const makeProjectPageDatabaseOperations = (
  input: ProjectPageDatabaseInput,
): ProjectPageDatabaseOperations => {
  const execute = executeWith(input, kernelWith(input));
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
      wrapStoreRead(() =>
        readSessionOperatorProfile(storeConnection(input.database), id),
      ),
  };
};
