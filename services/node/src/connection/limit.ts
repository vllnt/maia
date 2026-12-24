import { createHash } from "node:crypto";

import { type Connection, connectionSchema } from "@maiaos/protocol";

import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
} from "../storage/journal/index.js";

import {
  CONNECTION_AGGREGATE_TYPE,
  type ConnectionStoreContext,
} from "./records/index.js";
import { requireStoredConnection } from "./records/index.js";

/** The Node records vendor-reported limits as its own journaled observation. */
export const NODE_OBSERVER_ACTOR_ID = "actor_maia_node";

export type ConnectionLimitInput = {
  readonly connectionId: string;
  readonly limitedUntil: string;
};

const limitCommandIdentity = (input: ConnectionLimitInput) => {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        "maia.connection/limit/v1",
        input.connectionId,
        input.limitedUntil,
      ]),
    )
    .digest("hex");
  return {
    actorId: NODE_OBSERVER_ACTOR_ID,
    commandId: `connection.limit.${digest.slice(0, 48)}`,
    method: "connection.limit.record",
    requestDigest: digest,
  };
};

type LimitContext = Pick<ConnectionStoreContext, "database" | "now">;

const writeLimit = (
  context: LimitContext,
  connection: Connection,
  limitedUntil: string,
): void => {
  context.database
    .prepare(
      `UPDATE connections SET limited_until = ?, revision = revision + 1, updated_at = ?
       WHERE connection_id = ? AND revision = ?`,
    )
    .run(
      limitedUntil,
      context.now,
      connection.connectionId,
      Number(connection.revision),
    );
};

const limitJournalInput = (
  identity: ReturnType<typeof limitCommandIdentity>,
  connection: Connection,
  next: Connection,
): PersistedCommand => ({
  ...identity,
  aggregateId: connection.connectionId,
  aggregateType: CONNECTION_AGGREGATE_TYPE,
  eventPayloadJson: JSON.stringify({
    connectionId: connection.connectionId,
    limitedUntil: next.limitedUntil,
  }),
  eventType: "connection.limit.recorded",
  expectedRevision: BigInt(connection.revision),
  resultJson: JSON.stringify(next),
  targetId: connection.connectionId,
  targetType: CONNECTION_AGGREGATE_TYPE,
});

/**
 * Stores a vendor-reported usage-limit window. Replays of the same window are
 * no-ops, so a retried turn cannot advance the account revision twice.
 */
export const recordConnectionLimit = (
  context: LimitContext,
  input: ConnectionLimitInput,
): void => {
  const identity = limitCommandIdentity(input);
  if (findPersistedCommand(context.database, identity) !== undefined) return;
  const { connection } = requireStoredConnection(
    context.database,
    input.connectionId,
  );
  const next = connectionSchema.parse({
    ...connection,
    limitedUntil: input.limitedUntil,
    revision: (BigInt(connection.revision) + 1n).toString(),
    updatedAt: context.now,
  });
  commitCommandWithMutation({
    database: context.database,
    input: limitJournalInput(identity, connection, next),
    mutate: () => {
      writeLimit(context, connection, input.limitedUntil);
    },
    recordedAt: context.now,
  });
};
