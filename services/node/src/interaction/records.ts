import type { Interaction, InteractionDetail } from "@maiaos/protocol";
import {
  interactionAnswerSchema,
  interactionDetailSchema,
  interactionSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { asNodeRuntimeError, makeNodeRuntimeError } from "../runtime/errors.js";
import {
  readSession,
  statementWithBigInts,
} from "../session/storage/session-record.js";

import {
  type InteractionScope,
  type InteractionStoreContext,
  nullValue,
} from "./contract.js";
import {
  frozenAnswerSchemaDigest,
  interactionResponseDigest,
} from "./identity.js";

const storedRowSchema = Schema.Struct({
  actorId: Schema.String,
  interactionId: Schema.String,
  projectId: Schema.String,
  recordJson: Schema.String,
  resolvedAt: Schema.NullOr(Schema.String),
  sequence: Schema.BigInt,
  sessionId: Schema.String,
  status: Schema.NullOr(Schema.Literals(["answered", "cancelled"])),
});
const decodeRow = Schema.decodeUnknownSync(storedRowSchema);
export const interactionSelect = `SELECT i.sequence, i.interaction_id AS interactionId, i.project_id AS projectId,
  i.session_id AS sessionId, i.actor_id AS actorId, i.record_json AS recordJson,
  r.lifecycle_status AS status, r.resolved_at AS resolvedAt
  FROM interactions i LEFT JOIN interaction_resolutions r ON r.interaction_id = i.interaction_id`;

export const requireInteractionScope = (
  context: InteractionStoreContext,
  scope: InteractionScope,
) => {
  const session = readSession(context.database, scope.sessionId);
  if (session.projectId !== scope.projectId)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The interaction Session scope is unavailable.",
    );
  return session;
};
const requireCreationIdentity = (
  context: InteractionStoreContext,
  row: typeof storedRowSchema.Type,
  base: Interaction,
) => {
  if (
    row.sequence < 1n ||
    row.actorId !== context.actorId ||
    base.requestingActorId !== row.actorId ||
    base.interactionId !== row.interactionId ||
    base.projectId !== row.projectId ||
    base.sessionId !== row.sessionId ||
    base.lifecycleStatus !== "pending" ||
    base.revision !== "1" ||
    base.answerSchemaDigest !== frozenAnswerSchemaDigest(base) ||
    (row.status === null) !== (row.resolvedAt === null)
  )
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The stored interaction identity is invalid.",
    );
};
const projectInteraction = (
  context: InteractionStoreContext,
  row: typeof storedRowSchema.Type,
  base: Interaction,
): Interaction => {
  if (row.status !== null)
    return interactionSchema.parse({
      ...base,
      answeredAt: row.status === "answered" ? row.resolvedAt : nullValue,
      lifecycleStatus: row.status,
      revision: "2",
    });
  return base.expiresAt !== null && context.now >= base.expiresAt
    ? interactionSchema.parse({ ...base, lifecycleStatus: "expired" })
    : base;
};
export const decodeStoredInteraction = (
  context: InteractionStoreContext,
  value: unknown,
) => {
  try {
    const row = decodeRow(value);
    const base = interactionSchema.parse(JSON.parse(row.recordJson));
    requireCreationIdentity(context, row, base);
    return {
      base,
      interaction: projectInteraction(context, row, base),
      sequence: row.sequence,
    };
  } catch (error) {
    throw asNodeRuntimeError(
      error,
      "storage_corrupt",
      "The stored interaction is invalid.",
    );
  }
};
export const readStoredInteraction = (
  context: InteractionStoreContext,
  interactionId: string,
) => {
  const row = statementWithBigInts(
    context.database,
    `${interactionSelect} WHERE i.interaction_id = ? AND i.actor_id = ?`,
  ).get(interactionId, context.actorId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The interaction is unavailable.",
    );
  const stored = decodeStoredInteraction(context, row);
  requireInteractionScope(context, stored.base);
  return stored;
};
const responseRowSchema = Schema.Struct({
  actorId: Schema.String,
  answerJson: Schema.String,
  responseDigest: Schema.String,
});
const decodeResponseRow = Schema.decodeUnknownSync(responseRowSchema);
const readResponseRow = (
  context: InteractionStoreContext,
  interactionId: string,
) =>
  decodeResponseRow(
    context.database
      .prepare(
        `SELECT actor_id AS actorId, answer_json AS answerJson, response_digest AS responseDigest
    FROM interaction_resolutions WHERE interaction_id = ? AND actor_id = ? AND lifecycle_status = 'answered'`,
      )
      .get(interactionId, context.actorId),
  );
const detailFromResponse = (
  interaction: Interaction,
  row: typeof responseRowSchema.Type,
): InteractionDetail => {
  const answer = interactionAnswerSchema.parse(JSON.parse(row.answerJson));
  if (
    row.responseDigest !==
    interactionResponseDigest(interaction.interactionId, answer)
  )
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The stored interaction response digest is invalid.",
    );
  return interactionDetailSchema.parse({
    ...interaction,
    answer,
    respondingActorId: row.actorId,
    responseDigest: row.responseDigest,
  });
};
export const readInteractionDetail = (
  context: InteractionStoreContext,
  interaction: Interaction,
): InteractionDetail => {
  if (interaction.lifecycleStatus !== "answered")
    return interactionDetailSchema.parse(interaction);
  try {
    return detailFromResponse(
      interaction,
      readResponseRow(context, interaction.interactionId),
    );
  } catch (error) {
    throw asNodeRuntimeError(
      error,
      "storage_corrupt",
      "The stored interaction response is invalid.",
    );
  }
};
