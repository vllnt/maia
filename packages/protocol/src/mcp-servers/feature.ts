import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * The MCP servers a Node registers for its Sessions (T3 row 24): a person
 * adds or removes one with a previewed, confirmed change on the Node's own
 * machine, since a stdio server is a command the Node's harnesses start. An
 * Agent or a Session selects registered servers by name; Claude Code and
 * Codex Sessions get them through their own launch configuration.
 */
export const MCP_SERVERS_FEATURE_OPERATIONS = [
  {
    method: "mcp.servers.list",
    nodeHandler: "mcpServers",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request MCP server reads yet.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listMcpServers" },
  },
  {
    method: "mcp.servers.change.preview",
    nodeHandler: "mcpServers",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "command-id",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["preview"],
    projections: {
      agent: {
        access: "human-only",
        reason: "A person reviews the MCP server change before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      loopbackOnly: true,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewMcpServerChange" },
  },
  {
    method: "mcp.servers.change.confirm",
    nodeHandler: "mcpServers",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason: "Only a person confirms MCP server changes.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      loopbackOnly: true,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmMcpServerChange" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const MCP_SERVERS_FEATURE: MaiaOperationsFeature<
  "mcp-servers",
  typeof MCP_SERVERS_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "mcp-servers",
  operations: MCP_SERVERS_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/mcp-servers/v1",
});
