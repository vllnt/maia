import type { DatabaseSync } from "node:sqlite";

import { Effect, type Scope, type Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { PreviewProofs } from "../../session/preview-proof/index.js";
import {
  commitCommandWithMutation,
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

/** A confirmation's claim on its command: the target it holds and whether an earlier attempt wrote it. */
export type ShipClaim = {
  readonly retry: boolean;
  readonly targetJson: string;
};

/** What a ship and a merge keep in the Node's store: their receipts, and a claim while one runs. */
export type ShipStore = {
  /**
   * Claims the command for this confirmation before the code host sees a
   * write: the first claim stores `targetJson`, a later one reads the stored
   * target back. Refused while another confirmation of the command runs or
   * when its claim holds other input; released with the scope.
   */
  readonly claim: (
    identity: ShipIdentity,
    targetJson: string,
  ) => Effect.Effect<ShipClaim, NodeRuntimeError, Scope.Scope>;
  /** The target an earlier attempt of the command claimed, or none. */
  readonly findClaim: (
    identity: ShipIdentity,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
  /** A command's first receipt, which a retry answers with. */
  readonly findReceipt: (
    identity: ShipIdentity,
  ) => Effect.Effect<PersistedCommandResult | undefined, NodeRuntimeError>;
  /** The Node's one set of preview proofs. */
  readonly previewProofs: PreviewProofs;
  /** Journals the receipt and drops the command's claim in one transaction. */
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
const CLAIM = `SELECT actor_id AS actorId, method, request_digest AS requestDigest,
  target_json AS targetJson FROM ship_claims WHERE command_id = ?`;
const INSERT_CLAIM = `INSERT INTO ship_claims(command_id, actor_id, method,
  request_digest, target_json, claimed_at) VALUES (?, ?, ?, ?, ?, ?)`;
const DROP_CLAIM = "DELETE FROM ship_claims WHERE command_id = ?";

const titleOf = (row: unknown): string | undefined =>
  typeof row === "object" &&
  row !== null &&
  "title" in row &&
  typeof row.title === "string" &&
  row.title.trim().length > 0
    ? row.title
    : undefined;

const otherInput = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The command identifier was already used for different input.",
  );

const running = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "A confirmation of this command is running; retry once it ends.",
    true,
  );

/** The target stored for the command; refused when its claim holds other input. */
const storedClaim = (
  database: DatabaseSync,
  identity: ShipIdentity,
): string | undefined => {
  const { actorId, commandId, method, requestDigest } = identity;
  const row = database.prepare(CLAIM).get(commandId);
  if (row === undefined) return undefined;
  const same =
    row.actorId === actorId &&
    row.method === method &&
    row.requestDigest === requestDigest;
  if (!same || typeof row.targetJson !== "string") throw otherInput();
  return row.targetJson;
};

/** Claims the command unless a confirmation of it runs: inserts the first claim, reads back a later one. */
const claimRow = (
  database: DatabaseSync,
  active: Set<string>,
  claim: {
    readonly claimedAt: string;
    readonly identity: ShipIdentity;
    readonly targetJson: string;
  },
): ShipClaim => {
  const { claimedAt, identity, targetJson } = claim;
  const { actorId, commandId, method, requestDigest } = identity;
  if (active.has(commandId)) throw running();
  const stored = storedClaim(database, identity);
  if (stored === undefined)
    database
      .prepare(INSERT_CLAIM)
      .run(commandId, actorId, method, requestDigest, targetJson, claimedAt);
  active.add(commandId);
  return { retry: stored !== undefined, targetJson: stored ?? targetJson };
};

/** A store's `claim`: the row under the store's lock, the running mark until the scope closes. */
const claimWith =
  (
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
    active: Set<string>,
  ): ShipStore["claim"] =>
  (identity, targetJson) =>
    Effect.acquireRelease(
      wrapStoreWrite(semaphore, Effect.void, (claimedAt) =>
        claimRow(database, active, { claimedAt, identity, targetJson }),
      ),
      () => Effect.sync(() => active.delete(identity.commandId)),
    );

/** Journals the receipt and drops the claim in the same transaction. */
const recordReceipt = (
  database: DatabaseSync,
  record: ShipRecord,
  recordedAt: string,
): PersistedCommandResult =>
  commitCommandWithMutation({
    database,
    input: { ...record, aggregateId: record.commandId, expectedRevision: 0n },
    mutate: () => {
      database.prepare(DROP_CLAIM).run(record.commandId);
    },
    recordedAt,
  });

/**
 * Ship and merge receipts and claims over the Node's one connection. Each
 * command is a stream of its own, so its receipt commits at revision 0 and
 * a retry finds it. The commands running now live in this Node's memory: a
 * claim row outlives a stop, a running confirmation does not.
 */
export const makeShipDatabaseOperations = ({
  database,
  previewProofs,
  semaphore,
}: {
  readonly database: DatabaseSync;
  readonly previewProofs: PreviewProofs;
  readonly semaphore: Semaphore.Semaphore;
}): ShipDatabaseOperations => {
  const active = new Set<string>();
  return {
    ship: {
      claim: claimWith(database, semaphore, active),
      findClaim: (identity) =>
        wrapStoreRead(() => storedClaim(database, identity)),
      findReceipt: (identity) =>
        wrapStoreRead(() => findPersistedCommand(database, identity)),
      previewProofs,
      record: (record) =>
        wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
          recordReceipt(database, record, recordedAt),
        ),
      sessionTitle: (sessionId) =>
        wrapStoreRead(() => titleOf(database.prepare(TITLE).get(sessionId))),
    },
  };
};
