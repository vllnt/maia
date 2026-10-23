import {
  type AgentsChangeConfirmParameters,
  agentsChangeConfirmParametersSchema,
  type AgentsChangePreviewParameters,
  agentsChangePreviewParametersSchema,
  type AgentsListParameters,
  agentsListParametersSchema,
  type AgentsShowParameters,
  agentsShowParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

/**
 * Versioned Agent definitions: two reads, and a change a person previews,
 * then confirms; the confirmation carries its command id, so an unknown
 * outcome names what to reconcile.
 */
export const makeAgentsClient = (node: CliNodeOperations) => ({
  confirmAgentChange: (input: AgentsChangeConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      agentsChangeConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmAgentChange(parameters, options),
      { commandId: input.commandId },
    ),
  listAgents: (input: AgentsListParameters) =>
    node.runValidatedNodeOperation(
      input,
      agentsListParametersSchema,
      (client, parameters, options) => client.listAgents(parameters, options),
    ),
  previewAgentChange: (input: AgentsChangePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      agentsChangePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewAgentChange(parameters, options),
    ),
  showAgent: (input: AgentsShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      agentsShowParametersSchema,
      (client, parameters, options) => client.showAgent(parameters, options),
    ),
});

export type AgentsCliDependencies = ReturnType<typeof makeAgentsClient>;
