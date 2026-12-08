import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { PreviewProofs } from "../../session/preview-proof/index.js";
import {
  commitCommand,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
  wrapStoreRead,
  wrapStoreWrite,
} from "../../storage/journal/index.js";

/** Who a receipt names and what makes a retry of the same command the same. */
export type ShipIdentity = Pick<
  PersistedCommand,
  "actorId" | "commandId" | "method" | "requestDigest"
>;

/** A receipt to journal once a ship or a merge took effect on the code host. */
export type ShipRecord = ShipIdentity &
  Pick<
    PersistedCommand,
    | "aggregateType"
    | "eventPayloadJson"
    | "eventType"
    | "resultJson"
    | "targetId"
    | "targetType"
  >;

/** What a ship and a merge keep in the Node's store: receipts alone, no table of their own. */
export type ShipStore = {
  /** A command's first receipt, which a retry answers with. */
  readonly findReceipt: (
    identity: ShipIdentity,
  ) => Effect.Effect<PersistedCommandResult | undefined, NodeRuntimeError>;
  /** The Node's one set of preview proofs. */
  readonly previewProofs: PreviewProofs;
  readonly record: (
    record: ShipRecord,
  ) => Effect.Effect<PersistedCommandResult, NodeRuntimeError>;
  /** The Session's title, the default commit subject, or none. */
  readonly sessionTitle: (
    sessionId: string,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
};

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
