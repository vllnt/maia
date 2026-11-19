import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import { wrapStoreWriteAtLock } from "../storage/journal/index.js";

import {
  confirmReach,
  previewReach,
  type ReachConfirmation,
  type ReachStoreContext,
  readReachSetting,
} from "./store.js";

/** Reach requests share the Node's single writer, so a read sees each committed change. */
export const makeReachDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => {
  // Each Node holds one wrapper: a second would mint its own key and retire this one's proofs.
  const proofKey = randomBytes(32);
  const atLock = <TValue>(
    actorId: string,
    body: (context: ReachStoreContext) => TValue,
  ) =>
    wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
      body({ actorId, database, proofKey, sampleNow }),
    );
  return {
    confirmReach: (actorId: string, request: ReachConfirmation) =>
      atLock(actorId, (context) => confirmReach(context, request)),
    previewReach: (
      actorId: string,
      input: Parameters<typeof previewReach>[1],
    ) => atLock(actorId, (context) => previewReach(context, input)),
    readReach: wrapStoreWriteAtLock(semaphore, Effect.void, () =>
      readReachSetting(database),
    ),
  };
};

export type ReachDatabaseOperations = ReturnType<
  typeof makeReachDatabaseOperations
>;
