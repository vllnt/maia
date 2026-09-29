import {
  type AgentPermissionConfirmParameters,
  type AgentPermissionConfirmResult,
  agentPermissionConfirmResultSchema,
  type AgentPermissionPreviewParameters,
  type AgentPermissionPreviewResult,
  agentPermissionPreviewResultSchema,
} from "@maiaos/protocol";

import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";
import { MaiaClientError } from "../request/index.js";

const requireBinding = <T extends AgentPermissionPreviewParameters>(
  result: T,
  parameters: AgentPermissionPreviewParameters,
): T => {
  const operations = [...new Set(parameters.operationIds)].sort();
  if (
    result.commandId !== parameters.commandId ||
    result.sessionId !== parameters.sessionId ||
    result.workspaceId !== parameters.workspaceId ||
    result.expectedSessionRevision !== parameters.expectedSessionRevision ||
    result.expectedWorkspaceRevision !== parameters.expectedWorkspaceRevision ||
    result.definitionRef.key !== parameters.definitionRef.key ||
    result.definitionRef.version !== parameters.definitionRef.version ||
    result.definitionRef.contentDigest !==
      parameters.definitionRef.contentDigest ||
    result.operationIds.length !== operations.length ||
    result.operationIds.some((id, index) => id !== operations[index])
  )
    throw new MaiaClientError(
      "invalid_response",
      "The Agent permission response did not match the request.",
    );
  return result;
};

const parseConfirmation = (
  value: unknown,
  parameters: AgentPermissionConfirmParameters,
) => {
  const result = agentPermissionConfirmResultSchema.parse(value);
  requireBinding(result.grant, parameters);
  if (result.grant.inputDigest !== parameters.inputDigest)
    throw new MaiaClientError(
      "invalid_response",
      "The Agent permission digest did not match the request.",
    );
  return result;
};

export const makeAgentPermissionClient = (
  request: LocalNodeRequester,
): AgentPermissionClient => ({
  confirmAgentPermission: (parameters, options) =>
    request(
      { method: "session.agent-permission.confirm", parameters },
      {
        parse: (value) => parseConfirmation(value, parameters),
      },
      options,
    ),
  previewAgentPermission: (parameters, options) =>
    request(
      { method: "session.agent-permission.preview", parameters },
      {
        parse: (value) =>
          requireBinding(
            agentPermissionPreviewResultSchema.parse(value),
            parameters,
          ),
      },
      options,
    ),
});
export type AgentPermissionClient = {
  readonly confirmAgentPermission: (
    parameters: AgentPermissionConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<AgentPermissionConfirmResult>;
  readonly previewAgentPermission: (
    parameters: AgentPermissionPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<AgentPermissionPreviewResult>;
};
export {
  type AgentPermissionConfirmParameters,
  agentPermissionConfirmParametersSchema,
  type AgentPermissionConfirmResult,
  type AgentPermissionPreviewParameters,
  agentPermissionPreviewParametersSchema,
  type AgentPermissionPreviewResult,
} from "@maiaos/protocol";
