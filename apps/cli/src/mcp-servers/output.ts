import type {
  McpServerRecord,
  McpServersChangeConfirmResult,
  McpServersChangePreviewResult,
  McpServersListResult,
  McpServerTransport,
} from "@maiaos/sdk";

import { cell, formatRows, tab } from "../command-line/emit/index.js";

export type McpServersResult =
  | McpServersChangeConfirmResult
  | McpServersChangePreviewResult
  | McpServersListResult;

/** JSON output is the lossless SDK result; text is one line per row. */
export type CliMcpServersResult = {
  readonly command: McpServersResult["method"];
  readonly result: McpServersResult;
};

const transportText = (transport: McpServerTransport): string =>
  transport.kind === "http"
    ? cell(transport.url)
    : cell([transport.command, ...transport.args].join(" "));

const serverLine = (server: McpServerRecord): string =>
  tab([
    server.name,
    server.revision,
    server.transport.kind,
    transportText(server.transport),
  ]);

/** Everything a confirmation rests on: the change, the server it names and the window. */
const previewLines = (result: McpServersChangePreviewResult): string => {
  const { change, commandId, current, expiresAt } = result;
  const transport =
    change.kind === "add" ? change.server.transport : current?.transport;
  const name = change.kind === "add" ? change.server.name : change.name;
  return `${[
    tab([change.kind, name, `command=${commandId}`, `expires=${expiresAt}`]),
    ...(transport === undefined
      ? []
      : [`${transport.kind}=${transportText(transport)}`]),
    ...(change.kind === "remove"
      ? [`revision=${change.expectedRevision}`]
      : []),
  ].join("\n")}\n`;
};

/** Human text never carries the preview proof; `--json` does, for confirmation. */
export const formatMcpServersResult = ({
  result,
}: CliMcpServersResult): string => {
  switch (result.method) {
    case "mcp.servers.list":
      return formatRows(result.items, serverLine, {
        empty: "No MCP servers.",
        headers: ["NAME", "REVISION", "KIND", "TARGET"],
      });
    case "mcp.servers.change.preview":
      return previewLines(result);
    case "mcp.servers.change.confirm":
      return `${tab([result.server.name, result.server.state, result.server.revision, result.receipt.receiptId, result.delivery])}\n`;
  }
};
