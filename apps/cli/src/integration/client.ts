import {
  type IntegrationApplyClaudeCodeParameters,
  integrationApplyClaudeCodeParametersSchema,
  type IntegrationApplyCodexParameters,
  integrationApplyCodexParametersSchema,
  type IntegrationPlanClaudeCodeParameters,
  integrationPlanClaudeCodeParametersSchema,
  type IntegrationPlanCodexParameters,
  integrationPlanCodexParametersSchema,
  type IntegrationRemoveClaudeCodeParameters,
  integrationRemoveClaudeCodeParametersSchema,
  type IntegrationRemoveCodexParameters,
  integrationRemoveCodexParametersSchema,
  type IntegrationStatusClaudeCodeParameters,
  integrationStatusClaudeCodeParametersSchema,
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

const claudeCodeReadClient = (node: CliNodeOperations) => ({
  planClaudeCodeIntegration: (input: IntegrationPlanClaudeCodeParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationPlanClaudeCodeParametersSchema,
      (client, parameters, options) =>
        client.planClaudeCodeIntegration(parameters, options),
    ),
  statusClaudeCodeIntegration: (input: IntegrationStatusClaudeCodeParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationStatusClaudeCodeParametersSchema,
      (client, parameters, options) =>
        client.statusClaudeCodeIntegration(parameters, options),
    ),
});
const claudeCodeMutationClient = (node: CliNodeOperations) => ({
  applyClaudeCodeIntegration: (input: IntegrationApplyClaudeCodeParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationApplyClaudeCodeParametersSchema,
      (client, parameters, options) =>
        client.applyClaudeCodeIntegration(parameters, options),
      { commandId: input.commandId },
    ),
  removeClaudeCodeIntegration: (input: IntegrationRemoveClaudeCodeParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationRemoveClaudeCodeParametersSchema,
      (client, parameters, options) =>
        client.removeClaudeCodeIntegration(parameters, options),
      { commandId: input.commandId },
    ),
});

// A person approves the exact vendor binary that executor Sessions launch.
export const makeIntegrationClient = (node: CliNodeOperations) => ({
  ...readClient(node),
  ...mutationClient(node),
  ...claudeCodeReadClient(node),
  ...claudeCodeMutationClient(node),
});
export type IntegrationCliDependencies = ReturnType<
  typeof makeIntegrationClient
>;
