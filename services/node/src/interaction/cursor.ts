import { Buffer } from "node:buffer";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import type { InteractionListParameters } from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { statementWithBigInts } from "../session/storage/record/index.js";

import { type InteractionStoreContext, nullValue } from "./contract.js";

const secretKey = "interaction_cursor_secret_v1";
const secretSchema = Schema.Struct({
  value: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
});
const decodeSecret = Schema.decodeUnknownSync(secretSchema);
const secretRow = (context: InteractionStoreContext) =>
  context.database
    .prepare("SELECT value FROM storage_metadata WHERE key = ?")
    .get(secretKey);
export const initializeInteractionCursorSecret = (
  context: InteractionStoreContext,
): void => {
  const row = secretRow(context);
  if (row !== undefined) {
    decodeSecret(row);
    return;
  }
  context.database
    .prepare("INSERT INTO storage_metadata(key,value) VALUES(?,?)")
    .run(secretKey, randomBytes(32).toString("hex"));
};
const snapshotSchema = Schema.Struct({
  count: Schema.BigInt,
  expired: Schema.BigInt,
  head: Schema.BigInt,
  resolved: Schema.BigInt,
});
const decodeSnapshot = Schema.decodeUnknownSync(snapshotSchema);
export const interactionCollectionSnapshot = (
  context: InteractionStoreContext,
  input: InteractionListParameters,
) =>
  decodeSnapshot(
    statementWithBigInts(
      context.database,
      `SELECT count(*) AS count, COALESCE(max(i.sequence),0) AS head,
    count(r.interaction_id) AS resolved,
    COALESCE(sum(CASE WHEN r.interaction_id IS NULL AND i.expires_at IS NOT NULL AND i.expires_at <= ? THEN 1 ELSE 0 END),0) AS expired
    FROM interactions i LEFT JOIN interaction_resolutions r ON r.interaction_id = i.interaction_id
    WHERE i.project_id = ? AND i.session_id = ? AND i.actor_id = ?`,
    ).get(context.now, input.projectId, input.sessionId, context.actorId),
  );
export const staleInteractionCursor = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The interaction cursor is stale or outside this scope.",
    true,
  );
const cursorSequence = (
  cursor: string,
  head: bigint,
  sign: (sequence: bigint) => string,
): bigint => {
  const match = /^interaction_page_([1-9]\d{0,18})_([a-f0-9]{64})$/u.exec(
    cursor,
  );
  if (match?.[1] === undefined || match[2] === undefined)
    throw staleInteractionCursor();
  const sequence = BigInt(match[1]);
  const expected = sign(sequence);
  if (
    sequence > head ||
    expected.length !== cursor.length ||
    !timingSafeEqual(Buffer.from(expected), Buffer.from(cursor))
  )
    throw staleInteractionCursor();
  return sequence;
};
const cursorBinding = (
  context: InteractionStoreContext,
  input: InteractionListParameters,
  snapshot: typeof snapshotSchema.Type,
) => [
  "maia.interaction/cursor/v1",
  context.actorId,
  "interaction.list",
  input.projectId,
  input.sessionId,
  input.lifecycleStatus ?? nullValue,
  snapshot.count.toString(),
  snapshot.head.toString(),
  snapshot.resolved.toString(),
  snapshot.expired.toString(),
];
export const interactionCursorCodec = (
  context: InteractionStoreContext,
  input: InteractionListParameters,
  snapshot: typeof snapshotSchema.Type,
) => {
  const { value } = decodeSecret(secretRow(context));
  const binding = cursorBinding(context, input, snapshot);
  const sign = (sequence: bigint): string =>
    `interaction_page_${sequence.toString()}_${createHmac(
      "sha256",
      Buffer.from(value, "hex"),
    )
      .update(JSON.stringify([...binding, sequence.toString()]))
      .digest("hex")}`;
  return {
    after:
      input.afterCursor === undefined
        ? 0n
        : cursorSequence(input.afterCursor, snapshot.head, sign),
    sign,
  };
};
