import type { DatabaseSync } from "node:sqlite";

import type {
  ProjectGuardSetParameters,
  ProjectGuardSetResult,
  ProjectGuardShowResult,
} from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";

import { readProjectGuard } from "./limits.js";
import { setProjectGuard } from "./project-guard.js";

export type ProjectGuardDatabaseOperations = {
  readonly setProjectGuard: (input: {
    readonly actorId: string;
    readonly parameters: ProjectGuardSetParameters;
  }) => Effect.Effect<ProjectGuardSetResult, NodeRuntimeError>;
  readonly showProjectGuard: (
    projectId: string,
  ) => Effect.Effect<ProjectGuardShowResult, NodeRuntimeError>;
};

/** Guard writes share the Node's single writer, so admission sees each committed limit. */
export const makeProjectGuardDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): ProjectGuardDatabaseOperations => ({
  setProjectGuard: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      setProjectGuard(database, input, recordedAt),
    ),
  showProjectGuard: (projectId) =>
    wrapStoreRead(() => ({
      guard: readProjectGuard(database, projectId),
      method: "project.guard.show" as const,
    })),
});
