import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import { adoptSession } from "../../session/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommandResult,
  wrapStoreRead,
  wrapStoreWrite,
} from "../../storage/journal/index.js";

import type { DiscoveryDatabaseOperations, T3ImportInput } from "./model.js";
import { consumePreview, readPreview, storePreview } from "./previews.js";
import {
  readAdoption,
  readConnection,
  readKnowledge,
  readNativeIdentity,
  readTarget,
} from "./reads.js";

const T3_IMPORT_AGGREGATE_TYPE = "t3-import";

const recordT3Import = (
  database: DatabaseSync,
  input: T3ImportInput,
  recordedAt: string,
): PersistedCommandResult =>
  commitCommandWithMutation({
    database,
    input: {
      actorId: input.actorId,
      aggregateId: input.commandId,
      aggregateType: T3_IMPORT_AGGREGATE_TYPE,
      commandId: input.commandId,
      eventPayloadJson: "{}",
      eventType: "import.t3.confirmed",
      expectedRevision: 0n,
      method: "import.t3.confirm",
      requestDigest: input.requestDigest,
      resultJson: input.resultJson,
      targetId: input.commandId,
      targetType: T3_IMPORT_AGGREGATE_TYPE,
    },
    mutate: () => {
      consumePreview(database, input.previewId);
    },
    recordedAt,
  });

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

const makeReads = (
  database: DatabaseSync,
): Pick<
  DiscoveryDatabaseOperations,
  | "findDiscoveryCommand"
  | "readAdoptionTarget"
  | "readDiscoveryKnowledge"
  | "readDiscoveryPreview"
  | "readSessionAdoption"
  | "readSessionNativeIdentity"
  | "readSystemDefaultConnection"
> => ({
  findDiscoveryCommand: (input) =>
    wrapStoreRead(() => findPersistedCommand(database, input)),
  readAdoptionTarget: (workspaceId) =>
    wrapStoreRead(() => readTarget(database, workspaceId)),
  readDiscoveryKnowledge: wrapStoreRead(() => readKnowledge(database)),
  readDiscoveryPreview: (kind, previewId) =>
    wrapStoreRead(() => readPreview(database, kind, previewId)),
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
  confirmAdoption: confirmAdoption(database, semaphore),
  confirmT3Import: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      recordT3Import(database, input, recordedAt),
    ),
  storeDiscoveryPreview: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (now) => {
      storePreview(database, input, now);
    }),
});
