import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  MAX_MCP_SERVERS as maximumServers,
  MAX_SESSION_MCP_SERVERS as maximumSessionServers,
  MCP_SERVER_AGGREGATE_TYPE as aggregateType,
  MCP_SERVER_SCHEMA_VERSION as schemaVersion,
  mcpServerChangeEffectSchema,
  mcpServerRecordEffectSchema,
  mcpServersChangeConfirmParametersEffectSchema,
  mcpServersChangeConfirmResultEffectSchema,
  mcpServersChangePreviewParametersEffectSchema,
  mcpServersChangePreviewResultEffectSchema,
  mcpServersListParametersEffectSchema,
  mcpServersListResultEffectSchema,
  mcpServerSpecEffectSchema,
  mcpServerTransportEffectSchema,
} from "./effect-schema.js";

export const mcpServersListParametersSchema = makeEffectRuntimeSchema(
  mcpServersListParametersEffectSchema,
);
export type McpServersListParameters = InferRuntimeSchema<
  typeof mcpServersListParametersSchema
>;

export const mcpServersListResultSchema = makeEffectRuntimeSchema(
  mcpServersListResultEffectSchema,
);
export type McpServersListResult = InferRuntimeSchema<
  typeof mcpServersListResultSchema
>;

export const mcpServersChangePreviewParametersSchema = makeEffectRuntimeSchema(
  mcpServersChangePreviewParametersEffectSchema,
);
export type McpServersChangePreviewParameters = InferRuntimeSchema<
  typeof mcpServersChangePreviewParametersSchema
>;

export const mcpServersChangePreviewResultSchema = makeEffectRuntimeSchema(
  mcpServersChangePreviewResultEffectSchema,
);
export type McpServersChangePreviewResult = InferRuntimeSchema<
  typeof mcpServersChangePreviewResultSchema
>;

export const mcpServersChangeConfirmParametersSchema = makeEffectRuntimeSchema(
  mcpServersChangeConfirmParametersEffectSchema,
);
export type McpServersChangeConfirmParameters = InferRuntimeSchema<
  typeof mcpServersChangeConfirmParametersSchema
>;

export const mcpServersChangeConfirmResultSchema = makeEffectRuntimeSchema(
  mcpServersChangeConfirmResultEffectSchema,
);
export type McpServersChangeConfirmResult = InferRuntimeSchema<
  typeof mcpServersChangeConfirmResultSchema
>;

export const mcpServerSpecSchema = makeEffectRuntimeSchema(
  mcpServerSpecEffectSchema,
);
export type McpServerSpec = InferRuntimeSchema<typeof mcpServerSpecSchema>;

export const mcpServerTransportSchema = makeEffectRuntimeSchema(
  mcpServerTransportEffectSchema,
);
export type McpServerTransport = InferRuntimeSchema<
  typeof mcpServerTransportSchema
>;

export const mcpServerRecordSchema = makeEffectRuntimeSchema(
  mcpServerRecordEffectSchema,
);
export type McpServerRecord = InferRuntimeSchema<typeof mcpServerRecordSchema>;

export const mcpServerChangeSchema = makeEffectRuntimeSchema(
  mcpServerChangeEffectSchema,
);
export type McpServerChange = InferRuntimeSchema<typeof mcpServerChangeSchema>;

/** Public declarations stay independent of the private Effect schema module. */
export const MAX_MCP_SERVERS: number = maximumServers;
export const MAX_SESSION_MCP_SERVERS: number = maximumSessionServers;
export const MCP_SERVER_AGGREGATE_TYPE: "mcp_server" = aggregateType;
export const MCP_SERVER_SCHEMA_VERSION: "maia.mcp-server/v1" = schemaVersion;

/** The MCP server requests, as the Node API takes them. */
export type McpServersRequestPayload =
  | {
      readonly method: "mcp.servers.change.confirm";
      readonly parameters: McpServersChangeConfirmParameters;
    }
  | {
      readonly method: "mcp.servers.change.preview";
      readonly parameters: McpServersChangePreviewParameters;
    }
  | {
      readonly method: "mcp.servers.list";
      readonly parameters: McpServersListParameters;
    };
/** The MCP server results, as the Node API answers them. */
export type McpServersResultPayload =
  | McpServersChangeConfirmResult
  | McpServersChangePreviewResult
  | McpServersListResult;
