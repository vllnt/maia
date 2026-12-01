import {
  type IntegrationApplyAntigravityParameters,
  integrationApplyAntigravityParametersSchema,
  type IntegrationApplyClaudeCodeParameters,
  integrationApplyClaudeCodeParametersSchema,
  type IntegrationApplyCodexParameters,
  integrationApplyCodexParametersSchema,
  type IntegrationApplyGrokCliParameters,
  integrationApplyGrokCliParametersSchema,
  type IntegrationApplyMaiaAgentParameters,
  integrationApplyMaiaAgentParametersSchema,
  type IntegrationApplyPiParameters,
  integrationApplyPiParametersSchema,
  type IntegrationPlanAntigravityParameters,
  integrationPlanAntigravityParametersSchema,
  type IntegrationPlanClaudeCodeParameters,
  integrationPlanClaudeCodeParametersSchema,
  type IntegrationPlanCodexParameters,
  integrationPlanCodexParametersSchema,
  type IntegrationPlanGrokCliParameters,
  integrationPlanGrokCliParametersSchema,
  type IntegrationPlanMaiaAgentParameters,
  integrationPlanMaiaAgentParametersSchema,
  type IntegrationPlanPiParameters,
  integrationPlanPiParametersSchema,
  type IntegrationRemoveAntigravityParameters,
  integrationRemoveAntigravityParametersSchema,
  type IntegrationRemoveClaudeCodeParameters,
  integrationRemoveClaudeCodeParametersSchema,
  type IntegrationRemoveCodexParameters,
  integrationRemoveCodexParametersSchema,
  type IntegrationRemoveGrokCliParameters,
  integrationRemoveGrokCliParametersSchema,
  type IntegrationRemoveMaiaAgentParameters,
  integrationRemoveMaiaAgentParametersSchema,
  type IntegrationRemovePiParameters,
  integrationRemovePiParametersSchema,
  type IntegrationStatusAntigravityParameters,
  integrationStatusAntigravityParametersSchema,
  type IntegrationStatusClaudeCodeParameters,
  integrationStatusClaudeCodeParametersSchema,
  type IntegrationStatusCodexParameters,
  integrationStatusCodexParametersSchema,
  type IntegrationStatusGrokCliParameters,
  integrationStatusGrokCliParametersSchema,
  type IntegrationStatusMaiaAgentParameters,
  integrationStatusMaiaAgentParametersSchema,
  type IntegrationStatusPiParameters,
  integrationStatusPiParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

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

const maiaAgentReadClient = (node: CliNodeOperations) => ({
  planMaiaAgentIntegration: (input: IntegrationPlanMaiaAgentParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationPlanMaiaAgentParametersSchema,
      (client, parameters, options) =>
        client.planMaiaAgentIntegration(parameters, options),
    ),
  statusMaiaAgentIntegration: (input: IntegrationStatusMaiaAgentParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationStatusMaiaAgentParametersSchema,
      (client, parameters, options) =>
        client.statusMaiaAgentIntegration(parameters, options),
    ),
});
const maiaAgentMutationClient = (node: CliNodeOperations) => ({
  applyMaiaAgentIntegration: (input: IntegrationApplyMaiaAgentParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationApplyMaiaAgentParametersSchema,
      (client, parameters, options) =>
        client.applyMaiaAgentIntegration(parameters, options),
      { commandId: input.commandId },
    ),
  removeMaiaAgentIntegration: (input: IntegrationRemoveMaiaAgentParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationRemoveMaiaAgentParametersSchema,
      (client, parameters, options) =>
        client.removeMaiaAgentIntegration(parameters, options),
      { commandId: input.commandId },
    ),
});

const piReadClient = (node: CliNodeOperations) => ({
  planPiIntegration: (input: IntegrationPlanPiParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationPlanPiParametersSchema,
      (client, parameters, options) =>
        client.planPiIntegration(parameters, options),
    ),
  statusPiIntegration: (input: IntegrationStatusPiParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationStatusPiParametersSchema,
      (client, parameters, options) =>
        client.statusPiIntegration(parameters, options),
    ),
});

const piMutationClient = (node: CliNodeOperations) => ({
  applyPiIntegration: (input: IntegrationApplyPiParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationApplyPiParametersSchema,
      (client, parameters, options) =>
        client.applyPiIntegration(parameters, options),
      { commandId: input.commandId },
    ),
  removePiIntegration: (input: IntegrationRemovePiParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationRemovePiParametersSchema,
      (client, parameters, options) =>
        client.removePiIntegration(parameters, options),
      { commandId: input.commandId },
    ),
});

// A person approves the exact vendor binary that executor Sessions launch.
const antigravityReadClient = (node: CliNodeOperations) => ({
  planAntigravityIntegration: (input: IntegrationPlanAntigravityParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationPlanAntigravityParametersSchema,
      (client, parameters, options) =>
        client.planAntigravityIntegration(parameters, options),
    ),
  statusAntigravityIntegration: (
    input: IntegrationStatusAntigravityParameters,
  ) =>
    node.runValidatedNodeOperation(
      input,
      integrationStatusAntigravityParametersSchema,
      (client, parameters, options) =>
        client.statusAntigravityIntegration(parameters, options),
    ),
});

const antigravityMutationClient = (node: CliNodeOperations) => ({
  applyAntigravityIntegration: (input: IntegrationApplyAntigravityParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationApplyAntigravityParametersSchema,
      (client, parameters, options) =>
        client.applyAntigravityIntegration(parameters, options),
      { commandId: input.commandId },
    ),
  removeAntigravityIntegration: (
    input: IntegrationRemoveAntigravityParameters,
  ) =>
    node.runValidatedNodeOperation(
      input,
      integrationRemoveAntigravityParametersSchema,
      (client, parameters, options) =>
        client.removeAntigravityIntegration(parameters, options),
      { commandId: input.commandId },
    ),
});

const grokCliReadClient = (node: CliNodeOperations) => ({
  planGrokCliIntegration: (input: IntegrationPlanGrokCliParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationPlanGrokCliParametersSchema,
      (client, parameters, options) =>
        client.planGrokCliIntegration(parameters, options),
    ),
  statusGrokCliIntegration: (input: IntegrationStatusGrokCliParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationStatusGrokCliParametersSchema,
      (client, parameters, options) =>
        client.statusGrokCliIntegration(parameters, options),
    ),
});

const grokCliMutationClient = (node: CliNodeOperations) => ({
  applyGrokCliIntegration: (input: IntegrationApplyGrokCliParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationApplyGrokCliParametersSchema,
      (client, parameters, options) =>
        client.applyGrokCliIntegration(parameters, options),
      { commandId: input.commandId },
    ),
  removeGrokCliIntegration: (input: IntegrationRemoveGrokCliParameters) =>
    node.runValidatedNodeOperation(
      input,
      integrationRemoveGrokCliParametersSchema,
      (client, parameters, options) =>
        client.removeGrokCliIntegration(parameters, options),
      { commandId: input.commandId },
    ),
});

export const makeIntegrationClient = (node: CliNodeOperations) => ({
  ...readClient(node),
  ...mutationClient(node),
  ...claudeCodeReadClient(node),
  ...claudeCodeMutationClient(node),
  ...maiaAgentReadClient(node),
  ...maiaAgentMutationClient(node),
  ...piReadClient(node),
  ...piMutationClient(node),
  ...antigravityReadClient(node),
  ...antigravityMutationClient(node),
  ...grokCliReadClient(node),
  ...grokCliMutationClient(node),
});
export type IntegrationCliDependencies = ReturnType<
  typeof makeIntegrationClient
>;
