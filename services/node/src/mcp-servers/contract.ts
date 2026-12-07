import {
  type LocalNodeRequestPayload,
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  localNodeSuccessResultSchema,
} from "@maiaos/protocol";

export type McpServersRequest = Extract<
  LocalNodeRequestPayload,
  { method: `mcp.servers.${string}` }
>;
export type McpServersResult = Extract<
  LocalNodeSuccessResult,
  { method: `mcp.servers.${string}` }
>;

const isMcpServersMethod = (method: string): boolean =>
  method.startsWith("mcp.servers.");

export const parseMcpServersRequest = (raw: unknown): McpServersRequest => {
  const value = localNodeRequestPayloadSchema.parse(raw);
  if (!isMcpServersMethod(value.method))
    throw new TypeError("Expected an MCP server request.");
  return value as McpServersRequest;
};

export const parseMcpServersResult = (raw: unknown): McpServersResult => {
  const value = localNodeSuccessResultSchema.parse(raw);
  if (!isMcpServersMethod(value.method))
    throw new TypeError("Expected an MCP server result.");
  return value as McpServersResult;
};
