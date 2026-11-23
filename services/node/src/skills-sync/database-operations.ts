import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import { wrapStoreWriteAtLock } from "../storage/journal/index.js";

import {
  admitConfirmation,
  mintConfirmation,
  readSkillsSyncState,
  recordPin,
  type SkillsSyncConfirmation,
  type SkillsSyncStoreContext,
  type StoredPin,
} from "./store.js";

const writerOf =
  (
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
    proofKey: Uint8Array,
  ) =>
  <TValue>(
    actorId: string,
    body: (context: SkillsSyncStoreContext) => TValue,
  ) =>
    wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
      body({ actorId, database, proofKey, sampleNow }),
    );

/** Skills sync requests share the Node's single writer, so a read sees each committed change. */
export const makeSkillsSyncDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => {
  // Each Node holds one wrapper: a second would mint its own key and retire this one's proofs.
  const atLock = writerOf(database, semaphore, randomBytes(32));
  return {
    admitSkillsSyncConfirmation: (
      actorId: string,
      request: SkillsSyncConfirmation,
    ) => atLock(actorId, (context) => admitConfirmation(context, request)),
    mintSkillsSyncConfirmation: (
      actorId: string,
      input: Parameters<typeof mintConfirmation>[1],
    ) => atLock(actorId, (context) => mintConfirmation(context, input)),
    readSkillsSyncState: (workspace: string) =>
      wrapStoreWriteAtLock(semaphore, Effect.void, () =>
        readSkillsSyncState(database, workspace),
      ),
    recordSkillsSyncPin: (
      actorId: string,
      request: SkillsSyncConfirmation,
      stored: StoredPin,
    ) => atLock(actorId, (context) => recordPin(context, request, stored)),
  };
};

export type SkillsSyncDatabaseOperations = ReturnType<
  typeof makeSkillsSyncDatabaseOperations
>;
