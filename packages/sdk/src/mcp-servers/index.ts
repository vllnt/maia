export { makeMcpServersClient } from "./client.js";
export { type McpServersClient } from "./mcp-servers.js";
export {
  MAX_MCP_SERVERS,
  MAX_SESSION_MCP_SERVERS,
  type McpServerChange,
  mcpServerChangeSchema,
  type McpServerRecord,
  type McpServersChangeConfirmParameters,
  mcpServersChangeConfirmParametersSchema,
  type McpServersChangeConfirmResult,
  type McpServersChangePreviewParameters,
  mcpServersChangePreviewParametersSchema,
  type McpServersChangePreviewResult,
  type McpServersListParameters,
  mcpServersListParametersSchema,
  type McpServersListResult,
  type McpServerSpec,
  mcpServerSpecSchema,
  type McpServerTransport,
} from "@maiaos/protocol";
