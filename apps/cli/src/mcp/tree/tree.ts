const mcp = () => import("../index.js");
const mcpServers = () => import("../../mcp-servers/index.js");

/** Maia's MCP stdio server, and the Node's registry of MCP servers that Claude Code and Codex Sessions select from. */
export const MCP_TREE = {
  groups: [
    [
      "mcp server",
      "MCP servers registered on the Node for Sessions to select.",
    ],
  ],
  leaves: [
    [
      "mcp [--worker [--credential-file <path> --origin <url>]]",
      1,
      "",
      "Serve coordinator or worker tools over MCP stdio.",
      { kind: "local", node: true, run: [mcp, "runMcpCommand"] },
    ],
    [
      "mcp server list",
      1,
      "mcp.servers.list",
      "List the Node's MCP servers.",
      { run: [mcpServers, "runMcpServerList"] },
    ],
    [
      "mcp server add (<name> (--command <absolute-path> [--arg <argument>]... | --url <url>) [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["mcp.servers.change.preview", "mcp.servers.change.confirm"],
      "Register an MCP server after a preview.",
      { kind: "two-phase", run: [mcpServers, "runMcpServerAdd"] },
    ],
    [
      "mcp server remove (<name> --expected-revision <revision> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["mcp.servers.change.preview", "mcp.servers.change.confirm"],
      "Remove an MCP server after a preview.",
      { kind: "two-phase", run: [mcpServers, "runMcpServerRemove"] },
    ],
  ],
} as const;
