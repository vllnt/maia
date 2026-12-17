import { join } from "node:path";

import { Effect, type FileSystem } from "effect";

import { hash } from "../../../canonical-json/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

/**
 * Where a Session's checkpoints live: a Node-private bare repository outside
 * the Project's. Its objects borrow the Project's, so the Project's `.git`
 * gets no checkpoint object or ref, and a clone or mirror carries none.
 */
export const checkpointStorePath = (
  nodePrivateRoot: string,
  sessionId: string,
): string =>
  join(nodePrivateRoot, "session-checkpoints", hash(sessionId).slice(0, 40));

const alternatesOf = (store: string) =>
  join(store, "objects", "info", "alternates");

const storeFailed = () =>
  makeNodeRuntimeError(
    "path_invalid",
    "The Session's checkpoint store cannot be written.",
  );

/** Whether the store is ready: made, and borrowing the Project's objects. */
export const checkpointStoreReady = (
  fileSystem: FileSystem.FileSystem,
  store: string,
): Effect.Effect<boolean> =>
  fileSystem
    .exists(alternatesOf(store))
    .pipe(Effect.orElseSucceed(() => false));

/** The Git steps that make a store: a bare repository, and the Project's object folder it borrows. */
export type CheckpointStoreGit = {
  readonly init: Effect.Effect<unknown, NodeRuntimeError>;
  readonly projectObjects: Effect.Effect<string, NodeRuntimeError>;
};

/** Makes the store once: a bare repository whose objects borrow the Project's own. */
export const prepareCheckpointStore = Effect.fn(
  "SessionCheckpoint.prepareStore",
)(function* (
  fileSystem: FileSystem.FileSystem,
  git: CheckpointStoreGit,
  store: string,
) {
  if (yield* checkpointStoreReady(fileSystem, store)) return;
  yield* fileSystem
    .makeDirectory(store, { mode: 0o700, recursive: true })
    .pipe(Effect.mapError(storeFailed));
  yield* git.init;
  const objects = yield* git.projectObjects;
  yield* fileSystem
    .writeFileString(alternatesOf(store), `${objects}\n`)
    .pipe(Effect.mapError(storeFailed));
});

/** Removes the Session's store and every checkpoint in it; no worktree needed. */
export const dropCheckpointStore = (
  fileSystem: FileSystem.FileSystem,
  store: string,
): Effect.Effect<void, NodeRuntimeError> =>
  fileSystem
    .remove(store, { force: true, recursive: true })
    .pipe(Effect.mapError(storeFailed));
