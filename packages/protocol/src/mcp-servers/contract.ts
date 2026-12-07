import type { CommandReceipt } from "../command-receipt/index.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import {
  type InferRuntimeSchema,
  namedRuntimeSchema,
} from "../runtime-schema/index.js";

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

export type McpServersListResult = {
  readonly items: readonly McpServerRecord[];
  readonly method: "mcp.servers.list";
};
export const mcpServersListResultSchema =
  namedRuntimeSchema<McpServersListResult>()(
    makeEffectRuntimeSchema(mcpServersListResultEffectSchema),
  );

export const mcpServersChangePreviewParametersSchema = makeEffectRuntimeSchema(
  mcpServersChangePreviewParametersEffectSchema,
);
export type McpServersChangePreviewParameters = InferRuntimeSchema<
  typeof mcpServersChangePreviewParametersSchema
>;

export type McpServersChangePreviewResult =
  McpServersChangeConfirmParameters & {
    readonly actorId: string;
    readonly current?: McpServerRecord | undefined;
    readonly expiresAt: string;
    readonly issuedAt: string;
    readonly method: "mcp.servers.change.preview";
  };
export const mcpServersChangePreviewResultSchema =
  namedRuntimeSchema<McpServersChangePreviewResult>()(
    makeEffectRuntimeSchema(mcpServersChangePreviewResultEffectSchema),
  );

export const mcpServersChangeConfirmParametersSchema = makeEffectRuntimeSchema(
  mcpServersChangeConfirmParametersEffectSchema,
);
export type McpServersChangeConfirmParameters = InferRuntimeSchema<
  typeof mcpServersChangeConfirmParametersSchema
>;

export type McpServersChangeConfirmResult = {
  readonly actorId: string;
  readonly commandId: string;
  readonly delivery: "duplicate" | "new";
  readonly inputDigest: string;
  readonly kind: McpServerChange["kind"];
  readonly method: "mcp.servers.change.confirm";
  readonly receipt: CommandReceipt;
  readonly server: McpServerRecord;
};
export const mcpServersChangeConfirmResultSchema =
  namedRuntimeSchema<McpServersChangeConfirmResult>()(
    makeEffectRuntimeSchema(mcpServersChangeConfirmResultEffectSchema),
  );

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
