import type { McpServerSpec } from "@maiaos/protocol";

/**
 * The name a selected server takes in a harness's MCP configuration. The
 * prefix keeps it apart from Maia's worker server and from the person's own
 * servers, which a registered name could otherwise shadow.
 */
export const mcpServerKey = (name: string): string => `maia_mcp_${name}`;

/** The tool-name prefix a harness gives every tool of one selected server. */
export const mcpServerToolPrefix = (name: string): string =>
  `mcp__${mcpServerKey(name)}__`;

/** The selected servers as a harness's MCP server map: a command and its arguments, or a URL. */
export const selectedMcpServers = (
  servers: readonly McpServerSpec[] = [],
): Readonly<
  Record<
    string,
    | { readonly args: string[]; readonly command: string }
    | { readonly type: "http"; readonly url: string }
  >
> =>
  Object.fromEntries(
    servers.map(({ name, transport }) => [
      mcpServerKey(name),
      transport.kind === "stdio"
        ? { args: [...transport.args], command: transport.command }
        : { type: "http" as const, url: transport.url },
    ]),
  );
