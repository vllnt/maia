import {
  interactionCancelResultSchema,
  interactionCreateResultSchema,
  interactionRespondResultSchema,
  interactionSchema,
} from "@maiaos/protocol";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import {
  INTERACTION_AGGREGATE_TYPE,
  type InteractionMutationRequest,
  type InteractionStoreContext,
  nullValue,
} from "../base/index.js";
import { interactionCommandIdentity } from "../base/index.js";
import { readInteractionDetail, readStoredInteraction } from "../base/index.js";

import { prepareInteractionCreation } from "./create.js";
import { prepareInteractionResolution } from "./resolve.js";

type MutationContext = {
  readonly context: InteractionStoreContext;
  readonly identity: ReturnType<typeof interactionCommandIdentity>;
  readonly request: InteractionMutationRequest;
};
type PreparedMutation =
  | ReturnType<typeof prepareInteractionCreation>
  | ReturnType<typeof prepareInteractionResolution>;
const originalProjection = (
  context: InteractionStoreContext,
  persisted: PersistedCommandResult,
) => {
  const { base } = readStoredInteraction(context, persisted.targetId);
  const original = interactionSchema.parse(JSON.parse(persisted.resultJson));
  const creation = interactionSchema.parse({
    ...original,
    answeredAt: nullValue,
    lifecycleStatus: "pending",
    revision: "1",
  });
  if (JSON.stringify(creation) !== JSON.stringify(base))
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The interaction receipt does not match its immutable creation.",
    );
  return original;
};
const resultFromCommand = (
  { context, identity, request }: MutationContext,
  persisted: PersistedCommandResult,
) => {
  const interaction = originalProjection(context, persisted);
  const common = {
    actorId: context.actorId,
    commandId: identity.commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    inputDigest: `sha256:${identity.requestDigest}`,
    interaction,
    method: request.method,
    receipt: commandReceiptFromPersisted(identity.commandId, persisted),
  };
  if (request.method === "interaction.create")
    return interactionCreateResultSchema.parse(common);
  const result = {
    ...common,
    expectedRevision: request.parameters.expectedRevision,
  };
  return request.method === "interaction.cancel"
    ? interactionCancelResultSchema.parse(result)
    : interactionRespondResultSchema.parse({
        ...result,
        interaction: readInteractionDetail(context, interaction),
      });
};
const journalInput = (
  { identity }: MutationContext,
  prepared: PreparedMutation,
): PersistedCommand => ({
  ...identity,
  aggregateId: prepared.interaction.interactionId,
  aggregateType: INTERACTION_AGGREGATE_TYPE,
  eventPayloadJson: JSON.stringify({
    interactionId: prepared.interaction.interactionId,
    lifecycleStatus: prepared.interaction.lifecycleStatus,
    projectId: prepared.interaction.projectId,
    sessionId: prepared.interaction.sessionId,
  }),
  eventType: prepared.eventType,
  expectedRevision: prepared.expectedRevision,
  // Never copy answers into generic receipt results or event/observation payloads.
  resultJson: JSON.stringify(prepared.interaction),
  targetId: prepared.interaction.interactionId,
  targetType: INTERACTION_AGGREGATE_TYPE,
});
export const mutateInteraction = (
  context: InteractionStoreContext,
  request: InteractionMutationRequest,
) => {
  const mutation = {
    context,
    identity: interactionCommandIdentity(context.actorId, request),
    request,
  };
  const existing = findPersistedCommand(context.database, mutation.identity);
  if (existing !== undefined) return resultFromCommand(mutation, existing);
  const prepared =
    request.method === "interaction.create"
      ? prepareInteractionCreation(context, request.parameters)
      : prepareInteractionResolution(context, request);
  const persisted = commitCommandWithMutation({
    database: context.database,
    input: journalInput(mutation, prepared),
    mutate: prepared.apply,
    recordedAt: context.now,
  });
  return resultFromCommand(mutation, persisted);
};
