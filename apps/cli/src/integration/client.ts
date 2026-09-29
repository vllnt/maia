import {
  type IntegrationApplyCodexParameters,
  integrationApplyCodexParametersSchema,
  type IntegrationPlanCodexParameters,
  integrationPlanCodexParametersSchema,
  type IntegrationRemoveCodexParameters,
  integrationRemoveCodexParametersSchema,
  type IntegrationStatusCodexParameters,
  integrationStatusCodexParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/client.js";

const readClient = (node: CliNodeOperations) => ({
  planCodexIntegration: (input: IntegrationPlanCodexParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationPlanCodexParametersSchema,
      (client, parameters, options) =>
        client.planCodexIntegration(parameters, options),
    ),
  statusCodexIntegration: (input: IntegrationStatusCodexParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationStatusCodexParametersSchema,
      (client, parameters, options) =>
        client.statusCodexIntegration(parameters, options),
    ),
});
const mutationClient = (node: CliNodeOperations) => ({
  applyCodexIntegration: (input: IntegrationApplyCodexParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationApplyCodexParametersSchema,
      (client, parameters, options) =>
        client.applyCodexIntegration(parameters, options),
      { commandId: input.commandId },
    ),
  removeCodexIntegration: (input: IntegrationRemoveCodexParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationRemoveCodexParametersSchema,
      (client, parameters, options) =>
        client.removeCodexIntegration(parameters, options),
      { commandId: input.commandId },
    ),
});

// A person approves the exact Codex binary that executor Sessions launch.
export const makeIntegrationClient = (node: CliNodeOperations) => ({
  ...readClient(node),
  ...mutationClient(node),
});
export type IntegrationCliDependencies = ReturnType<
  typeof makeIntegrationClient
>;
