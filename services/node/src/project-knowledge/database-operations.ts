import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { PreviewProofs } from "../session/preview-proof/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";

import {
  type ProjectKnowledgeSet,
  readSessionProjectKnowledge,
  searchKnowledge,
} from "./read/index.js";
import { executeProjectKnowledgeStoreRequest } from "./store.js";
import type {
  ProjectKnowledgeOperatorRequest,
  ProjectKnowledgeOperatorResult,
  ProjectKnowledgeSearchResult,
} from "./stored/index.js";

export type ProjectKnowledgeDatabaseOperations = {
  /** Operator requests; each runs at the Node's single writer lock, previews and chunks included. */
  readonly executeProjectKnowledgeRequest: (input: {
    readonly actorId: string;
    readonly previewProofs: PreviewProofs;
    readonly request: ProjectKnowledgeOperatorRequest;
  }) => Effect.Effect<ProjectKnowledgeOperatorResult, NodeRuntimeError>;
  /** What a turn of a Session carries of its Project's knowledge; each turn's delivery reads it. */
  readonly readSessionProjectKnowledge: (
    sessionId: string,
  ) => Effect.Effect<ProjectKnowledgeSet | undefined, NodeRuntimeError>;
  /** A Session's search of its own Project; a search the index cannot answer falls back to a scan and logs that. */
  readonly searchProjectKnowledge: (
    projectId: string,
    parameters: { readonly limit?: number; readonly query: string },
  ) => Effect.Effect<ProjectKnowledgeSearchResult, NodeRuntimeError>;
};

export type ProjectKnowledgeDatabaseInput = {
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
};

const readSessionKnowledge =
  (
    database: DatabaseSync,
  ): ProjectKnowledgeDatabaseOperations["readSessionProjectKnowledge"] =>
  (sessionId) =>
    Effect.try({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "storage_failed",
          "The Project knowledge could not be read.",
        ),
      try: () => readSessionProjectKnowledge(database, sessionId),
    });

const searchKnowledgeOf =
  (
    database: DatabaseSync,
  ): ProjectKnowledgeDatabaseOperations["searchProjectKnowledge"] =>
  (projectId, parameters) =>
    wrapStoreRead(() => searchKnowledge(database, projectId, parameters)).pipe(
      Effect.tap(({ via }) =>
        via === "scan"
          ? Effect.logWarning(
              "The Project knowledge index could not answer; a bounded scan answered instead.",
            )
          : Effect.void,
      ),
      Effect.map(({ result }) => result),
    );

/** Project knowledge storage over the Node's one connection. */
export const makeProjectKnowledgeDatabaseOperations = ({
  database,
  semaphore,
}: ProjectKnowledgeDatabaseInput): ProjectKnowledgeDatabaseOperations => ({
  executeProjectKnowledgeRequest: ({ actorId, previewProofs, request }) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      executeProjectKnowledgeStoreRequest(
        { actorId, database, now, previewProofs },
        request,
      ),
    ),
  readSessionProjectKnowledge: readSessionKnowledge(database),
  searchProjectKnowledge: searchKnowledgeOf(database),
});
