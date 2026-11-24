import type { DatabaseSync } from "node:sqlite";

import type { ProjectInstructions } from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { PreviewProofs } from "../session/preview-proof/index.js";
import { wrapStoreWrite } from "../storage/journal/index.js";

import type {
  ProjectInstructionsRequest,
  ProjectInstructionsResult,
} from "./contract.js";
import { readSessionProjectInstructions } from "./records.js";
import { executeProjectInstructionsStoreRequest } from "./store.js";

export type ProjectInstructionsDatabaseOperations = {
  /** Operator requests; each runs at the Node's single writer lock. */
  readonly executeProjectInstructionsRequest: (
    actorId: string,
    request: ProjectInstructionsRequest,
  ) => Effect.Effect<ProjectInstructionsResult, NodeRuntimeError>;
  /** The instructions of a Session's Project, or none when it has none; each turn's delivery reads them. */
  readonly readSessionProjectInstructions: (
    sessionId: string,
  ) => Effect.Effect<ProjectInstructions | undefined, NodeRuntimeError>;
};

export type ProjectInstructionsDatabaseInput = {
  readonly database: DatabaseSync;
  /** The Node's one set of preview proofs, which the Session previews share. */
  readonly previewProofs: PreviewProofs;
  readonly semaphore: Semaphore.Semaphore;
};

/** Project instructions storage over the Node's one connection. */
export const makeProjectInstructionsDatabaseOperations = ({
  database,
  previewProofs,
  semaphore,
}: ProjectInstructionsDatabaseInput): ProjectInstructionsDatabaseOperations => ({
  executeProjectInstructionsRequest: (actorId, request) =>
    wrapStoreWrite(semaphore, Effect.void, (now) =>
      executeProjectInstructionsStoreRequest(
        { actorId, database, now, previewProofs },
        request,
      ),
    ),
  readSessionProjectInstructions: (sessionId) =>
    Effect.try({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "storage_failed",
          "The Project instructions could not be read.",
        ),
      try: () => readSessionProjectInstructions(database, sessionId),
    }),
});
