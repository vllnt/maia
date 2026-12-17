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

const notMoved = () =>
  makeNodeRuntimeError(
    "path_invalid",
    "The checkpoint's objects cannot move into the Session's store.",
  );

/** Git's folders of loose objects, named by the first two digits of their names, and of packs. */
const OBJECT_FOLDER = /^(?:[\da-f]{2}|pack)$/u;

/** A pack's index goes last: Git finds a pack through its index, so the store never lists a pack it lacks. */
const indexLast = (names: readonly string[]) =>
  names.toSorted(
    (left, right) =>
      Number(left.endsWith(".idx")) - Number(right.endsWith(".idx")),
  );

/** Moves each file of one folder into another, which it makes first; a file there already holds the same object. */
const moveFolder = (
  fileSystem: FileSystem.FileSystem,
  from: string,
  to: string,
) =>
  fileSystem.readDirectory(from).pipe(
    Effect.tap(() => fileSystem.makeDirectory(to, { recursive: true })),
    Effect.flatMap((names) =>
      Effect.forEach(
        indexLast(names),
        (name) => fileSystem.rename(join(from, name), join(to, name)),
        { discard: true },
      ),
    ),
  );

/** Moves the objects Git wrote to a scratch object folder into the store's object folder. */
export const promoteObjects = (
  fileSystem: FileSystem.FileSystem,
  scratch: string,
  objects: string,
): Effect.Effect<void, NodeRuntimeError> =>
  fileSystem.readDirectory(scratch).pipe(
    Effect.flatMap((folders) =>
      Effect.forEach(
        folders.filter((folder) => OBJECT_FOLDER.test(folder)),
        (folder) =>
          moveFolder(fileSystem, join(scratch, folder), join(objects, folder)),
        { discard: true },
      ),
    ),
    Effect.mapError(notMoved),
  );
