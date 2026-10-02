import type { DatabaseSync } from "node:sqlite";

import type {
  ProjectGuardConfirmParameters,
  ProjectGuardConfirmResult,
  ProjectGuardPreviewParameters,
  ProjectGuardPreviewResult,
  ProjectGuardShowResult,
} from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";

import { readProjectGuard } from "./limits.js";
import { previewProjectGuard } from "./preview.js";
import { confirmProjectGuard } from "./project-guard.js";

export type ProjectGuardDatabaseOperations = {
  readonly confirmProjectGuard: (input: {
    readonly actorId: string;
    readonly parameters: ProjectGuardConfirmParameters;
  }) => Effect.Effect<ProjectGuardConfirmResult, NodeRuntimeError>;
  readonly previewProjectGuard: (input: {
    readonly actorId: string;
    readonly parameters: ProjectGuardPreviewParameters;
  }) => Effect.Effect<ProjectGuardPreviewResult, NodeRuntimeError>;
  readonly showProjectGuard: (
    projectId: string,
  ) => Effect.Effect<ProjectGuardShowResult, NodeRuntimeError>;
};

/** Guard writes share the Node's single writer, so admission sees each committed limit. */
export const makeProjectGuardDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): ProjectGuardDatabaseOperations => ({
  confirmProjectGuard: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      confirmProjectGuard(database, input, recordedAt),
    ),
  previewProjectGuard: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      previewProjectGuard(database, input, recordedAt),
    ),
  showProjectGuard: (projectId) =>
    wrapStoreRead(() => ({
      guard: readProjectGuard(database, projectId),
      method: "project.guard.show" as const,
    })),
});
