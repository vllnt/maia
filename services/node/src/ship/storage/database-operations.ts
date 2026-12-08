import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, type Scope, type Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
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

/** What a confirmation claims before the code host sees a write: its command, the target it lands on, and the receipt's target. */
export type ShipClaimRecord = Pick<
  PersistedCommand,
  "targetId" | "targetType"
> & {
  readonly identity: ShipIdentity;
  readonly targetJson: string;
};

/** A confirmation's claim on its command: the target it holds and whether an earlier attempt journaled it. */
export type ShipClaim = {
  readonly retry: boolean;
  readonly targetJson: string;
};

/** What a ship and a merge keep in the Node's store: their claims and receipts, both in the command journal. */
export type ShipStore = {
  /**
   * Claims the command for this confirmation before the code host sees a
   * write: the first claim journals the target, a later one reads it back.
   * Refused while another confirmation of the command runs here or when its
   * claim holds other input. The running mark ends with the scope: on
   * success, failure and interruption alike.
   */
  readonly claim: (
    claim: ShipClaimRecord,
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
  readonly record: (
    record: ShipRecord,
  ) => Effect.Effect<PersistedCommandResult, NodeRuntimeError>;
  /** The Session's title, the default commit subject, or none. */
  readonly sessionTitle: (
    sessionId: string,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
};

export type ShipDatabaseOperations = { readonly ship: ShipStore };

/** Each claim journals under a stream of its own, named by its command. */
const CLAIM_AGGREGATE = "ship-claim";

const TITLE = "SELECT title FROM sessions WHERE session_id = ?";

const titleOf = (row: unknown): string | undefined =>
  typeof row === "object" &&
  row !== null &&
  "title" in row &&
  typeof row.title === "string" &&
  row.title.trim().length > 0
    ? row.title
    : undefined;

const running = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "A confirmation of this command is running; retry once it ends.",
    true,
  );

/** A claim's own command ID: a fixed length, so every command ID has one. */
const claimCommandId = (commandId: string): string =>
  `claim_${createHash("sha256").update(commandId).digest("hex")}`;

const claimIdentity = (identity: ShipIdentity): ShipIdentity => ({
  ...identity,
  commandId: claimCommandId(identity.commandId),
});

/**
 * Journals the claim unless a confirmation of the command runs here. The
 * receipt table's one row per command ID makes it atomic: a later claim
 * with the same input reads the first back, one with other input fails.
 */
const claimRow = (
  database: DatabaseSync,
  active: Set<string>,
  claim: ShipClaimRecord & { readonly claimedAt: string },
): ShipClaim => {
  const { claimedAt, identity, targetId, targetJson, targetType } = claim;
  const { commandId, method } = identity;
  if (active.has(commandId)) throw running();
  const ownIdentity = claimIdentity(identity);
  const persisted = commitCommand(
    database,
    {
      ...ownIdentity,
      aggregateId: ownIdentity.commandId,
      aggregateType: CLAIM_AGGREGATE,
      eventPayloadJson: JSON.stringify({ commandId, method }),
      eventType: "pr.claimed",
      expectedRevision: 0n,
      resultJson: targetJson,
      targetId,
      targetType,
    },
    claimedAt,
  );
  active.add(commandId);
  return { retry: persisted.duplicate, targetJson: persisted.resultJson };
};

/** A store's `claim`: the row under the store's lock, the running mark until the scope closes. */
const claimWith =
  (
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
    active: Set<string>,
  ): ShipStore["claim"] =>
  (claim) =>
    Effect.acquireRelease(
      wrapStoreWrite(semaphore, Effect.void, (claimedAt) =>
        claimRow(database, active, { ...claim, claimedAt }),
      ),
      () => Effect.sync(() => active.delete(claim.identity.commandId)),
    );

/** A store's `record`: the receipt at revision 0 of the command's own stream. */
const recordWith =
  (
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
  ): ShipStore["record"] =>
  (record) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      commitCommand(
        database,
        { ...record, aggregateId: record.commandId, expectedRevision: 0n },
        recordedAt,
      ),
    );

/**
 * Ship and merge claims and receipts over the Node's one connection. Each
 * command is a stream of its own, so its receipt commits at revision 0 and
 * a retry finds it. The commands running now live in this Node's memory: a
 * claim outlives a stop, a running confirmation does not.
 */
export const makeShipDatabaseOperations = ({
  database,
  previewProofs,
  semaphore,
}: {
  readonly database: DatabaseSync;
  readonly previewProofs: PreviewProofs;
  readonly semaphore: Semaphore.Semaphore;
}): ShipDatabaseOperations => ({
  ship: {
    claim: claimWith(database, semaphore, new Set<string>()),
    findClaim: (identity) =>
      wrapStoreRead(
        () =>
          findPersistedCommand(database, claimIdentity(identity))?.resultJson,
      ),
    findReceipt: (identity) =>
      wrapStoreRead(() => findPersistedCommand(database, identity)),
    previewProofs,
    record: recordWith(database, semaphore),
    sessionTitle: (sessionId) =>
      wrapStoreRead(() => titleOf(database.prepare(TITLE).get(sessionId))),
  },
});
