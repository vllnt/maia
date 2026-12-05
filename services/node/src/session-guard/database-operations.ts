import type { DatabaseSync } from "node:sqlite";

import type {
  ProjectGuardConfirmParameters,
  ProjectGuardConfirmResult,
  ProjectGuardPreviewParameters,
  ProjectGuardPreviewResult,
  ProjectGuardShowResult,
} from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/journal/index.js";

import {
  readSessionLineage,
  readSessionSubtree,
  requireChildAdmission,
  type SessionLineage,
  type SessionSubtree,
} from "./admission.js";
import { readProjectGuard } from "./limits.js";
import { checkManagerAdmission } from "./manager.js";
import { previewProjectGuard } from "./preview.js";
import { confirmProjectGuard } from "./project-guard.js";

type ChildAdmissionInput = Parameters<typeof requireChildAdmission>[1];

type CreationLock = {
  holders: number;
  readonly permit: Semaphore.Semaphore;
};

/**
 * One creation at a time per parent. A lock lives while a creation holds or
 * awaits it and leaves the map when the last one ends, even if interrupted.
 */
const makeCreationLocks = () => {
  const locks = new Map<string, CreationLock>();
  const enter = (parentSessionId: string) =>
    Effect.sync(() => {
      const lock = locks.get(parentSessionId) ?? {
        holders: 0,
        permit: Semaphore.makeUnsafe(1),
      };
      lock.holders += 1;
      locks.set(parentSessionId, lock);
      return lock;
    });
  const leave = (parentSessionId: string, lock: CreationLock) =>
    Effect.sync(() => {
      lock.holders -= 1;
      if (lock.holders === 0) locks.delete(parentSessionId);
    });
  return <TResult, TError>(
    parentSessionId: string,
    effect: Effect.Effect<TResult, TError>,
  ) =>
    Effect.acquireUseRelease(
      enter(parentSessionId),
      (lock) => lock.permit.withPermit(effect),
      (lock) => leave(parentSessionId, lock),
    );
};

export type ProjectGuardDatabaseOperations = {
  /**
   * Reads whether the guards admit this child now. The create transaction
   * decides; this check spares the work a refused child would waste.
   */
  readonly checkChildAdmission: (
    child: ChildAdmissionInput,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Reads whether a top-level orchestrator's manager slot is free; the create transaction decides. */
  readonly checkManagerAdmission: (
    input: Parameters<typeof checkManagerAdmission>[1],
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly confirmProjectGuard: (input: {
    readonly actorId: string;
    readonly parameters: ProjectGuardConfirmParameters;
  }) => Effect.Effect<ProjectGuardConfirmResult, NodeRuntimeError>;
  readonly previewProjectGuard: (input: {
    readonly actorId: string;
    readonly parameters: ProjectGuardPreviewParameters;
  }) => Effect.Effect<ProjectGuardPreviewResult, NodeRuntimeError>;
  /** A Session's role, depth and parent; an unknown Session reads as an unparented worker. */
  readonly readSessionLineage: (
    sessionId: string,
  ) => Effect.Effect<SessionLineage, NodeRuntimeError>;
  /** A Session's children and whether the depth guard admits another: the Node shows tools by them. */
  readonly readSessionSubtree: (
    sessionId: string,
  ) => Effect.Effect<SessionSubtree, NodeRuntimeError>;
  /**
   * Runs `effect`, the work a child needs before its row exists (its
   * worktree), as the one such creation in flight for its parent. Depth and
   * live children count per parent, so racing creates of one parent cannot
   * all pass an admission check before the first one inserts, and another
   * parent's creation never waits.
   */
  readonly serializeChildCreation: <TResult, TError>(
    parentSessionId: string,
    effect: Effect.Effect<TResult, TError>,
  ) => Effect.Effect<TResult, TError>;
  readonly showProjectGuard: (
    projectId: string,
  ) => Effect.Effect<ProjectGuardShowResult, NodeRuntimeError>;
};

/** The guard reads: each one decides in a later write transaction, so none holds a lock. */
const makeGuardReads = (database: DatabaseSync) => ({
  checkChildAdmission: (child: ChildAdmissionInput) =>
    wrapStoreRead(() => {
      requireChildAdmission(database, child);
    }),
  checkManagerAdmission: (input: Parameters<typeof checkManagerAdmission>[1]) =>
    wrapStoreRead(() => {
      checkManagerAdmission(database, input);
    }),
  readSessionLineage: (sessionId: string) =>
    wrapStoreRead(() => readSessionLineage(database, sessionId)),
  readSessionSubtree: (sessionId: string) =>
    wrapStoreRead(() => readSessionSubtree(database, sessionId)),
  showProjectGuard: (projectId: string) =>
    wrapStoreRead(() => ({
      guard: readProjectGuard(database, projectId),
      method: "project.guard.show" as const,
    })),
});

/** Guard writes share the Node's single writer, so admission sees each committed limit. */
export const makeProjectGuardDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): ProjectGuardDatabaseOperations => ({
  ...makeGuardReads(database),
  confirmProjectGuard: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      confirmProjectGuard(database, input, recordedAt),
    ),
  previewProjectGuard: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      previewProjectGuard(database, input, recordedAt),
    ),
  // Creations in flight die with the Node, so the locks need no storage.
  serializeChildCreation: makeCreationLocks(),
});
