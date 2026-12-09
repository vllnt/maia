import {
  type McpServersChangeConfirmParameters,
  mcpServersChangeConfirmParametersSchema,
  type McpServersChangePreviewParameters,
  mcpServersChangePreviewParametersSchema,
  type McpServersListParameters,
  mcpServersListParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

/**
 * The Node's MCP server registry: a read, and a change a person previews,
 * then confirms; the confirmation carries its command ID, so an unknown
 * outcome names what to reconcile.
 */
export const makeMcpServersClient = (node: CliNodeOperations) => ({
  confirmMcpServerChange: (input: McpServersChangeConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      mcpServersChangeConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmMcpServerChange(parameters, options),
      { commandId: input.commandId },
    ),
  listMcpServers: (input: McpServersListParameters) =>
    node.runValidatedNodeOperation(
      input,
      mcpServersListParametersSchema,
      (client, parameters, options) =>
        client.listMcpServers(parameters, options),
    ),
  previewMcpServerChange: (input: McpServersChangePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      mcpServersChangePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewMcpServerChange(parameters, options),
    ),
});

export type McpServersCliDependencies = ReturnType<typeof makeMcpServersClient>;
