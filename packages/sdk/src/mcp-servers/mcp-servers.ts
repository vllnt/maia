import type {
  McpServersChangeConfirmParameters,
  McpServersChangeConfirmResult,
  McpServersChangePreviewParameters,
  McpServersChangePreviewResult,
  McpServersListParameters,
  McpServersListResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type McpServersClient = {
  readonly confirmMcpServerChange: (
    parameters: McpServersChangeConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<McpServersChangeConfirmResult>;
  readonly listMcpServers: (
    parameters: McpServersListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<McpServersListResult>;
  readonly previewMcpServerChange: (
    parameters: McpServersChangePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<McpServersChangePreviewResult>;
};
