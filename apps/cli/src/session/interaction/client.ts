import {
  type InteractionCancelParameters,
  interactionCancelParametersSchema,
  type InteractionCreateParameters,
  interactionCreateParametersSchema,
  type InteractionListParameters,
  interactionListParametersSchema,
  type InteractionRespondParameters,
  interactionRespondParametersSchema,
  type InteractionShowParameters,
  interactionShowParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../../local-node/index.js";

const readClient = (node: CliNodeOperations) => ({
  listInteractions: (input: InteractionListParameters) =>
    node.runValidatedNodeOperation(
      input,
      interactionListParametersSchema,
      (client, parameters, options) =>
        client.listInteractions(parameters, options),
    ),
  showInteraction: (input: InteractionShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      interactionShowParametersSchema,
      (client, parameters, options) =>
        client.showInteraction(parameters, options),
    ),
});
const mutationClient = (node: CliNodeOperations) => ({
  cancelInteraction: (input: InteractionCancelParameters) =>
    node.runValidatedNodeOperation(
      input,
      interactionCancelParametersSchema,
      (client, parameters, options) =>
        client.cancelInteraction(parameters, options),
      { commandId: input.commandId },
    ),
  createInteraction: (input: InteractionCreateParameters) =>
    node.runValidatedNodeOperation(
      input,
      interactionCreateParametersSchema,
      (client, parameters, options) =>
        client.createInteraction(parameters, options),
      { commandId: input.commandId },
    ),
  respondToInteraction: (input: InteractionRespondParameters) =>
    node.runValidatedNodeOperation(
      input,
      interactionRespondParametersSchema,
      (client, parameters, options) =>
        client.respondToInteraction(parameters, options),
      { commandId: input.commandId },
    ),
});

// Extends the existing invocation-owned CliNodeDiscovery Effect layer and SDK boundary.
export const makeInteractionClient = (node: CliNodeOperations) => ({
  ...readClient(node),
  ...mutationClient(node),
});
export type InteractionCliDependencies = ReturnType<
  typeof makeInteractionClient
>;
