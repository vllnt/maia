import {
  type Interaction,
  INTERACTION_EXPIRED_ERROR_CODE,
  interactionDetailSchema,
  interactionSchema,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  type InteractionMutationRequest,
  type InteractionStoreContext,
  nullValue,
} from "../base/index.js";
import { interactionResponseDigest } from "../base/index.js";
import { readStoredInteraction } from "../base/index.js";

type ResolutionRequest = Exclude<
  InteractionMutationRequest,
  { readonly method: "interaction.create" }
>;
const requirePending = (
  context: InteractionStoreContext,
  request: ResolutionRequest,
): Interaction => {
  const { interaction } = readStoredInteraction(
    context,
    request.parameters.interactionId,
  );
  if (interaction.lifecycleStatus === "expired")
    throw makeNodeRuntimeError(
      INTERACTION_EXPIRED_ERROR_CODE,
      "The interaction has expired.",
    );
  if (
    interaction.lifecycleStatus !== "pending" ||
    interaction.revision !== request.parameters.expectedRevision
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The interaction is closed or its revision has changed.",
    );
  if (context.now < interaction.createdAt)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Node clock precedes the interaction's creation.",
      true,
    );
  return interaction;
};
const resolutionProjection = (
  context: InteractionStoreContext,
  request: ResolutionRequest,
  current: Interaction,
): Interaction =>
  interactionSchema.parse({
    ...current,
    answeredAt:
      request.method === "interaction.respond" ? context.now : nullValue,
    lifecycleStatus:
      request.method === "interaction.respond" ? "answered" : "cancelled",
    revision: "2",
  });
const validateFrozenAnswer = (
  request: ResolutionRequest,
  interaction: Interaction,
): void => {
  if (request.method !== "interaction.respond") return;
  try {
    interactionDetailSchema.parse({
      ...interaction,
      answer: request.parameters.answer,
      respondingActorId: interaction.requestingActorId,
      responseDigest: interactionResponseDigest(
        interaction.interactionId,
        request.parameters.answer,
      ),
    });
  } catch {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The answer does not match the frozen interaction choices.",
    );
  }
};
const insertResolution = (
  context: InteractionStoreContext,
  request: ResolutionRequest,
): void => {
  requirePending(context, request);
  const answer =
    request.method === "interaction.respond"
      ? request.parameters.answer
      : undefined;
  context.database
    .prepare(
      `INSERT INTO interaction_resolutions(interaction_id,actor_id,lifecycle_status,resolved_at,answer_json,response_digest)
    VALUES(?,?,?,?,?,?)`,
    )
    .run(
      request.parameters.interactionId,
      context.actorId,
      answer === undefined ? "cancelled" : "answered",
      context.now,
      answer === undefined ? nullValue : JSON.stringify(answer),
      answer === undefined
        ? nullValue
        : interactionResponseDigest(request.parameters.interactionId, answer),
    );
};
export const prepareInteractionResolution = (
  context: InteractionStoreContext,
  request: ResolutionRequest,
) => {
  const current = requirePending(context, request);
  const interaction = resolutionProjection(context, request, current);
  validateFrozenAnswer(request, interaction);
  return {
    apply: () => {
      insertResolution(context, request);
    },
    eventType:
      request.method === "interaction.respond"
        ? "interaction.answered"
        : "interaction.cancelled",
    expectedRevision: BigInt(request.parameters.expectedRevision),
    interaction,
  };
};
