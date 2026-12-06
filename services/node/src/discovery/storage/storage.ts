import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import { findGrantRefusal } from "../../connection/index.js";
import { adoptSession, managerSessionTitle } from "../../session/index.js";
import {
  findPersistedCommand,
  wrapStoreRead,
  wrapStoreWrite,
} from "../../storage/journal/index.js";
import { makeClaimDatabaseOperations } from "../claim/index.js";

import type { AdoptionTarget, DiscoveryDatabaseOperations } from "./model.js";
import {
  consumePreview,
  readPreview,
  readPreviewByCommand,
  reissuePreview,
  storePreview,
} from "./previews.js";
import {
  readAdoption,
  readConnection,
  readKnowledge,
  readNativeIdentity,
  readTarget,
  readTurnKeys,
  readWorkspacesAt,
} from "./reads.js";

const confirmAdoption =
  (
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
  ): DiscoveryDatabaseOperations["confirmAdoption"] =>
  ({ previewId, ...input }) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      adoptSession(
        database,
        {
          ...input,
          consume: () => {
            consumePreview(database, previewId);
          },
        },
        recordedAt,
      ),
    );

const readTargetWithTitle = (
  database: DatabaseSync,
  workspaceId: string,
): AdoptionTarget | undefined => {
  const row = readTarget(database, workspaceId);
  if (row === undefined) return undefined;
  const { projectName, ...target } = row;
  return {
    ...target,
    managerTitle: (owner) => managerSessionTitle(projectName, owner),
  };
};

const makeReads = (
  database: DatabaseSync,
): Pick<
  DiscoveryDatabaseOperations,
  | "findDiscoveryCommand"
  | "readAdoptionTarget"
  | "readDiscoveryKnowledge"
  | "readDiscoveryPreview"
  | "readDiscoveryPreviewByCommand"
  | "readSessionAdoption"
  | "readSessionNativeIdentity"
  | "readSystemDefaultConnection"
> => ({
  findDiscoveryCommand: (input) =>
    wrapStoreRead(() => findPersistedCommand(database, input)),
  readAdoptionTarget: (workspaceId) =>
    wrapStoreRead(() => readTargetWithTitle(database, workspaceId)),
  readDiscoveryKnowledge: wrapStoreRead(() => readKnowledge(database)),
  readDiscoveryPreview: (kind, previewId) =>
    wrapStoreRead(() => readPreview(database, kind, previewId)),
  readDiscoveryPreviewByCommand: (kind, commandId) =>
    wrapStoreRead(() => readPreviewByCommand(database, kind, commandId)),
  readSessionAdoption: (sessionId) =>
    wrapStoreRead(() => readAdoption(database, sessionId)),
  readSessionNativeIdentity: (sessionId) =>
    wrapStoreRead(() => readNativeIdentity(database, sessionId)),
  readSystemDefaultConnection: (executor) =>
    wrapStoreRead(() => readConnection(database, executor)),
});

/** Discovery's own rows, written by the Node's single writer. */
export const makeDiscoveryDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): DiscoveryDatabaseOperations => ({
  ...makeReads(database),
  findAdoptionGrantRefusal: (subject) =>
    wrapStoreRead(() => findGrantRefusal(database, subject)),
  ...makeClaimDatabaseOperations(database, semaphore),
  confirmAdoption: confirmAdoption(database, semaphore),
  readAdoptionWorkspacesAt: (checkoutPath) =>
    wrapStoreRead(() => readWorkspacesAt(database, checkoutPath)),
  readSessionTurnKeys: (sessionId) =>
    wrapStoreRead(() => readTurnKeys(database, sessionId)),
  reissueDiscoveryPreview: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (now) => {
      reissuePreview(database, input, now);
    }),
  storeDiscoveryPreview: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (now) => {
      storePreview(database, input, now);
    }),
});
