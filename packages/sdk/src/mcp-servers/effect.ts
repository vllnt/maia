import {
  mcpServerChangeSchema,
  type McpServersChangeConfirmParameters,
  type McpServersChangeConfirmResult,
  mcpServersChangeConfirmResultSchema,
  type McpServersChangePreviewParameters,
  type McpServersChangePreviewResult,
  mcpServersChangePreviewResultSchema,
  mcpServersListResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { McpServersClient } from "./mcp-servers.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The MCP server response did not match the request.",
    );
};

/** Equal values with any key order, so a trimmed echo still matches. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, nested: unknown) =>
    typeof nested !== "object" || nested === null || Array.isArray(nested)
      ? nested
      : Object.fromEntries(
          Object.entries(nested).toSorted(([left], [right]) =>
            left.localeCompare(right),
          ),
        ),
  );

const parsePreview = (
  value: unknown,
  input: McpServersChangePreviewParameters,
): McpServersChangePreviewResult => {
  const result = mcpServersChangePreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      canonical(result.change) ===
        canonical(mcpServerChangeSchema.parse(input.change)),
  );
  return result;
};

/** The confirmed server is the one the change named, at the revision it makes. */
const parseConfirm = (
  value: unknown,
  input: McpServersChangeConfirmParameters,
): McpServersChangeConfirmResult => {
  const result = mcpServersChangeConfirmResultSchema.parse(value);
  const change = mcpServerChangeSchema.parse(input.change);
  requireMatch(
    result.commandId === input.commandId &&
      result.inputDigest === input.inputDigest &&
      result.kind === change.kind &&
      (change.kind === "add"
        ? result.server.name === change.server.name &&
          canonical(result.server.transport) ===
            canonical(change.server.transport)
        : result.server.name === change.name &&
          BigInt(result.server.revision) ===
            BigInt(change.expectedRevision) + 1n),
  );
  return result;
};

/** The Node's MCP server registry; a confirm with an unknown outcome reports `outcome_unknown`. */
export const makeMcpServersOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<McpServersClient, MaiaClientError | TError> => ({
  confirmMcpServerChange: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "mcp.servers.change.confirm", parameters },
        { parse: (value) => parseConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  listMcpServers: (parameters, options) =>
    request(
      { method: "mcp.servers.list", parameters },
      { parse: (value) => mcpServersListResultSchema.parse(value) },
      options,
    ),
  previewMcpServerChange: (parameters, options) =>
    request(
      { method: "mcp.servers.change.preview", parameters },
      { parse: (value) => parsePreview(value, parameters) },
      options,
    ),
});
