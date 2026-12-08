import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import type { PreviewProofs } from "../session/preview-proof/index.js";
import {
  commitCommand,
  findPersistedCommand,
  wrapStoreRead,
  wrapStoreWrite,
} from "../storage/journal/index.js";

import type { ShipStore } from "./contract.js";

export type ShipDatabaseOperations = { readonly ship: ShipStore };

const TITLE = "SELECT title FROM sessions WHERE session_id = ?";

const titleOf = (row: unknown): string | undefined =>
  typeof row === "object" &&
  row !== null &&
  "title" in row &&
  typeof row.title === "string" &&
  row.title.trim().length > 0
    ? row.title
    : undefined;

/**
 * Ship and merge receipts over the Node's one connection. Each command is a
 * stream of its own, so its receipt commits at revision 0 and a retry finds
 * it; nothing else changes in the same transaction.
 */
export const makeShipDatabaseOperations = (input: {
  readonly database: DatabaseSync;
  readonly previewProofs: PreviewProofs;
  readonly semaphore: Semaphore.Semaphore;
}): ShipDatabaseOperations => ({
  ship: {
    findReceipt: (identity) =>
      wrapStoreRead(() => findPersistedCommand(input.database, identity)),
    previewProofs: input.previewProofs,
    record: (record) =>
      wrapStoreWrite(input.semaphore, Effect.void, (recordedAt) =>
        commitCommand(
          input.database,
          { ...record, aggregateId: record.commandId, expectedRevision: 0n },
          recordedAt,
        ),
      ),
    sessionTitle: (sessionId) =>
      wrapStoreRead(() =>
        titleOf(input.database.prepare(TITLE).get(sessionId)),
      ),
  },
});
