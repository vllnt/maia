import type {
  AgentPermissionConfirmParameters,
  AgentPermissionConfirmResult,
  AgentPermissionPreviewParameters,
  AgentPermissionPreviewResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeAgentPermissionOperations } from "./effect.js";

export const makeAgentPermissionClient = (
  request: LocalNodeRequester,
): AgentPermissionClient =>
  toPromiseClient<AgentPermissionClient>(
    makeAgentPermissionOperations(fromPromiseRequester(request)),
  );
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
