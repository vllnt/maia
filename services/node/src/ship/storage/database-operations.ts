import type { DatabaseSync } from "node:sqlite";

import { Effect, Schema, type Scope, type Semaphore } from "effect";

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

/** A confirmation's claim on its command: who holds it, its input without the preview's seal, and the target it lands on. */
export type ShipClaim = {
  readonly identity: ShipIdentity;
  readonly inputJson: string;
  readonly targetJson: string;
};

/** What a ship and a merge keep in the Node's store: their claims, apart from the journal, and their receipts in it. */
export type ShipStore = {
  /**
   * Writes the claim before the code host sees a write. Refused when the
   * command has a receipt, which a retry answers, or a claim with other
   * input; the same claim again changes nothing.
   */
  readonly claim: (claim: ShipClaim) => Effect.Effect<void, NodeRuntimeError>;
  /** The claim an earlier attempt of the command left, or none. */
  readonly findClaim: (
    commandId: string,
  ) => Effect.Effect<ShipClaim | undefined, NodeRuntimeError>;
  /** A command's first receipt, which a retry answers with. */
  readonly findReceipt: (
    identity: ShipIdentity,
  ) => Effect.Effect<PersistedCommandResult | undefined, NodeRuntimeError>;
  /**
   * Holds the command for one confirmation until the scope closes: on
   * success, failure and interruption alike. Refused, as retryable, while
   * another confirmation of the command holds it.
   */
  readonly hold: (
    commandId: string,
  ) => Effect.Effect<void, NodeRuntimeError, Scope.Scope>;
  /** The Node's one set of preview proofs. */
  readonly previewProofs: PreviewProofs;
  /** Journals the receipt and drops the command's claim, which the receipt replaces. */
  readonly record: (
    record: ShipRecord,
  ) => Effect.Effect<PersistedCommandResult, NodeRuntimeError>;
  /** Drops the command's claim once an attempt failed before any write took effect. */
  readonly release: (
    commandId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** The Session's title, the default commit subject, or none. */
  readonly sessionTitle: (
    sessionId: string,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
};

export type ShipDatabaseOperations = { readonly ship: ShipStore };

const TITLE = "SELECT title FROM sessions WHERE session_id = ?";

const READ_CLAIM = `SELECT actor_id AS actorId, command_id AS commandId, method,
  request_digest AS requestDigest, input_json AS inputJson, target_json AS targetJson
  FROM ship_claims WHERE command_id = ?`;

const INSERT_CLAIM = `INSERT INTO ship_claims(command_id, actor_id, method,
  request_digest, input_json, target_json, claimed_at) VALUES (?, ?, ?, ?, ?, ?, ?)`;

const DELETE_CLAIM = "DELETE FROM ship_claims WHERE command_id = ?";

const claimRowSchema = Schema.Struct({
  actorId: Schema.String,
  commandId: Schema.String,
  inputJson: Schema.String,
  method: Schema.String,
  requestDigest: Schema.String,
  targetJson: Schema.String,
});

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

const otherInput = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The command identifier was already used for different input.",
  );

const readClaim = (
  database: DatabaseSync,
  commandId: string,
): ShipClaim | undefined => {
  const row = database.prepare(READ_CLAIM).get(commandId);
  if (row === undefined) return undefined;
  const { inputJson, targetJson, ...identity } =
    Schema.decodeUnknownSync(claimRowSchema)(row);
  return { identity, inputJson, targetJson };
};

const sameIdentity = (left: ShipIdentity, right: ShipIdentity): boolean =>
  left.actorId === right.actorId &&
  left.method === right.method &&
  left.requestDigest === right.requestDigest;

/** Writes the claim unless a receipt or another claim holds the command: the store's lock makes the check and the write one step. */
const claimRow = (
  database: DatabaseSync,
  claim: ShipClaim,
  claimedAt: string,
): void => {
  const { identity, inputJson, targetJson } = claim;
  if (findPersistedCommand(database, identity) !== undefined) throw running();
  const earlier = readClaim(database, identity.commandId);
  if (earlier !== undefined) {
    if (!sameIdentity(earlier.identity, identity)) throw otherInput();
    return;
  }
  database
    .prepare(INSERT_CLAIM)
    .run(
      identity.commandId,
      identity.actorId,
      identity.method,
      identity.requestDigest,
      inputJson,
      targetJson,
      claimedAt,
    );
};

/** A store's `hold`: the command's running mark in this Node's memory until the scope closes. */
const holdWith =
  (active: Set<string>): ShipStore["hold"] =>
  (commandId) =>
    Effect.acquireRelease(
      Effect.suspend(() => {
        if (active.has(commandId)) return Effect.fail(running());
        active.add(commandId);
        return Effect.void;
      }),
      () => Effect.sync(() => active.delete(commandId)),
    );

/** A store's `record`: the receipt at revision 0 of the command's own stream and the claim it replaces dropped, in one transaction. */
const recordWith =
  (
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
  ): ShipStore["record"] =>
  (record) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      commitCommandWithMutation({
        database,
        input: {
          ...record,
          aggregateId: record.commandId,
          expectedRevision: 0n,
        },
        mutate: () => {
          database.prepare(DELETE_CLAIM).run(record.commandId);
        },
        recordedAt,
      }),
    );

/**
 * Ship and merge claims and receipts over the Node's one connection. Each
 * command is a stream of its own, so its receipt commits at revision 0 and
 * a retry finds it. A claim lives in a table of its own, never in the
 * receipts or the events a client reads. The commands running now live in
 * this Node's memory: a claim outlives a stop, a running confirmation does
 * not.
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
    claim: (claim) =>
      wrapStoreWrite(semaphore, Effect.void, (claimedAt) => {
        claimRow(database, claim, claimedAt);
      }),
    findClaim: (commandId) =>
      wrapStoreRead(() => readClaim(database, commandId)),
    findReceipt: (identity) =>
      wrapStoreRead(() => findPersistedCommand(database, identity)),
    hold: holdWith(new Set<string>()),
    previewProofs,
    record: recordWith(database, semaphore),
    release: (commandId) =>
      wrapStoreWrite(semaphore, Effect.void, () => {
        database.prepare(DELETE_CLAIM).run(commandId);
      }),
    sessionTitle: (sessionId) =>
      wrapStoreRead(() => titleOf(database.prepare(TITLE).get(sessionId))),
  },
});
