import {
  type Interaction,
  type InteractionCreateParameters,
  interactionSchema,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import { type InteractionStoreContext, nullValue } from "./contract.js";
import { initializeInteractionCursorSecret } from "./cursor.js";
import { frozenAnswerSchemaDigest } from "./identity.js";
import { requireInteractionCapacity } from "./policy.js";
import { requireInteractionScope } from "./records.js";

const requireCreation = (
  context: InteractionStoreContext,
  input: InteractionCreateParameters,
): void => {
  const session = requireInteractionScope(context, input);
  if (
    session.state !== "idle" ||
    session.revision !== input.expectedSessionRevision
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The selected Session is no longer idle at the expected revision.",
      true,
    );
  if (input.expiresAt !== undefined && input.expiresAt <= context.now)
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The interaction expiry must be later than Node's current time.",
    );
  requireInteractionCapacity(context, input.sessionId);
};
const creationRecord = (
  context: InteractionStoreContext,
  input: InteractionCreateParameters,
): Interaction =>
  interactionSchema.parse({
    activationId: nullValue,
    answeredAt: nullValue,
    answerSchemaDigest: frozenAnswerSchemaDigest(input),
    body: input.body,
    createdAt: context.now,
    expiresAt: input.expiresAt ?? nullValue,
    interactionId: context.newInteractionId(),
    kind: input.kind,
    lifecycleStatus: "pending",
    ...(input.kind === "selection" ? { options: input.options } : {}),
    origin: input.origin,
    projectId: input.projectId,
    requestingActorId: context.actorId,
    revision: "1",
    schemaVersion: "maia.interaction/v1",
    sessionId: input.sessionId,
    subject: input.subject,
    wakeDisposition: "record-only",
  });
const insertCreation = (
  context: InteractionStoreContext,
  record: Interaction,
): void => {
  initializeInteractionCursorSecret(context);
  context.database
    .prepare(
      `INSERT INTO interactions(interaction_id,project_id,session_id,actor_id,created_at,expires_at,record_json)
    VALUES(?,?,?,?,?,?,?)`,
    )
    .run(
      record.interactionId,
      record.projectId,
      record.sessionId,
      record.requestingActorId,
      record.createdAt,
      record.expiresAt,
      JSON.stringify(record),
    );
};
export const prepareInteractionCreation = (
  context: InteractionStoreContext,
  input: InteractionCreateParameters,
) => {
  requireCreation(context, input);
  const interaction = creationRecord(context, input);
  return {
    apply: () => {
      requireCreation(context, input);
      insertCreation(context, interaction);
    },
    eventType: "interaction.created",
    expectedRevision: 0n,
    interaction,
  };
};
