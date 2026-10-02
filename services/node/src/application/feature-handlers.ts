import type { LocalNodeRequestPayload } from "@maiaos/protocol";
import type {
  MaiaFeatureNodeHandler,
  MaiaFeatureNodeHandlerMethod,
} from "@maiaos/protocol/feature-registry";

import { executeApprovalRequest } from "../approval/index.js";
import { executeConnectionRequest } from "../connection/index.js";
import { executeDiscoveryRequest } from "../discovery/index.js";
import { executeInteractionRequest } from "../interaction/index.js";
import { executeOrchestrationRequest } from "../orchestration/index.js";
import { executePresentationRequest } from "../presentation/index.js";
import {
  executeProjectMetadataRequest,
  executeProjectWorkspaceContainerRequest,
  executeProjectWorkspaceRequest,
} from "../project-workspace/application/index.js";
import { executeRemoteNodeRequest } from "../remote/registry/index.js";
import { executeSessionRequest } from "../session/application/index.js";
import { executeTurnRequest } from "../session/turn/application/index.js";
import {
  executeLiveTerminalRequest,
  executeTerminalRequest,
} from "../terminal/application/index.js";
import { executeVoiceRequest } from "../voice/index.js";

type Executor = (...arguments_: never[]) => unknown;
type ExecutorServices<TExecutor extends Executor> = Parameters<TExecutor>[0];
/** The executor's requests narrowed to the methods its feature registers. */
type FeatureRequest<
  TExecutor extends Executor,
  THandler extends MaiaFeatureNodeHandler,
> = Extract<
  Parameters<TExecutor>[1],
  { readonly method: MaiaFeatureNodeHandlerMethod<THandler> }
>;

// Each projection narrows one authoritative executor and registers no new
// authority; the exactness check below compares it with the registry.
const containerOperations = (
  services: ExecutorServices<typeof executeProjectWorkspaceContainerRequest>,
  request: FeatureRequest<
    typeof executeProjectWorkspaceContainerRequest,
    "container"
  >,
) => executeProjectWorkspaceContainerRequest(services, request);
const sessionOperations = (
  services: ExecutorServices<typeof executeSessionRequest>,
  request: FeatureRequest<typeof executeSessionRequest, "session">,
) => executeSessionRequest(services, request);
const turnOperations = (
  services: ExecutorServices<typeof executeTurnRequest>,
  request: FeatureRequest<typeof executeTurnRequest, "turn">,
) => executeTurnRequest(services, request);
const projectWorkspaceOperations = (
  services: ExecutorServices<typeof executeProjectWorkspaceRequest>,
  request: FeatureRequest<
    typeof executeProjectWorkspaceRequest,
    "projectWorkspace"
  >,
) => executeProjectWorkspaceRequest(services, request);
const projectMetadataOperations = (
  services: ExecutorServices<typeof executeProjectMetadataRequest>,
  request: FeatureRequest<
    typeof executeProjectMetadataRequest,
    "projectMetadata"
  >,
) => executeProjectMetadataRequest(services, request);
const approvalOperations = (
  services: ExecutorServices<typeof executeApprovalRequest>,
  request: FeatureRequest<typeof executeApprovalRequest, "approval">,
) => executeApprovalRequest(services, request);
const connectionOperations = (
  services: ExecutorServices<typeof executeConnectionRequest>,
  request: FeatureRequest<typeof executeConnectionRequest, "connection">,
) => executeConnectionRequest(services, request);
const discoveryOperations = (
  services: ExecutorServices<typeof executeDiscoveryRequest>,
  request: FeatureRequest<typeof executeDiscoveryRequest, "discovery">,
) => executeDiscoveryRequest(services, request);
const interactionOperations = (
  services: ExecutorServices<typeof executeInteractionRequest>,
  request: FeatureRequest<typeof executeInteractionRequest, "interaction">,
) => executeInteractionRequest(services, request);
const runOperations = (
  services: ExecutorServices<typeof executeOrchestrationRequest>,
  request: FeatureRequest<typeof executeOrchestrationRequest, "run">,
) => executeOrchestrationRequest(services, request);
const presentationOperations = (
  services: ExecutorServices<typeof executePresentationRequest>,
  request: FeatureRequest<typeof executePresentationRequest, "presentation">,
) => executePresentationRequest(services, request);
const remoteNodeOperations = (
  services: ExecutorServices<typeof executeRemoteNodeRequest>,
  request: FeatureRequest<typeof executeRemoteNodeRequest, "remoteNode">,
) => executeRemoteNodeRequest(services, request);
const terminalOperations = (
  services: ExecutorServices<typeof executeTerminalRequest>,
  request: FeatureRequest<typeof executeTerminalRequest, "terminal">,
) => executeTerminalRequest(services, request);
const liveTerminalOperations = (
  services: ExecutorServices<typeof executeLiveTerminalRequest>,
  request: FeatureRequest<typeof executeLiveTerminalRequest, "terminalLive">,
) => executeLiveTerminalRequest(services, request);

export const NODE_FEATURE_HANDLERS = {
  approval: approvalOperations,
  connection: connectionOperations,
  container: containerOperations,
  discovery: discoveryOperations,
  interaction: interactionOperations,
  presentation: presentationOperations,
  projectMetadata: projectMetadataOperations,
  projectWorkspace: projectWorkspaceOperations,
  remoteNode: remoteNodeOperations,
  run: runOperations,
  session: sessionOperations,
  terminal: terminalOperations,
  terminalLive: liveTerminalOperations,
  turn: turnOperations,
  voice: executeVoiceRequest,
} as const satisfies Record<MaiaFeatureNodeHandler, unknown>;

type AssertExact<TLeft, TRight> = [TLeft] extends [TRight]
  ? [TRight] extends [TLeft]
    ? true
    : never
  : never;

type HandlerRequest<THandler> = THandler extends (
  ...arguments_: infer TArguments
) => unknown
  ? TArguments[1]
  : never;
type HandlerRequestMethod<THandler> =
  HandlerRequest<THandler> extends {
    readonly method: infer TMethod;
  }
    ? TMethod
    : never;
type InvalidNodeFeatureHandler = {
  [THandler in MaiaFeatureNodeHandler]: [
    AssertExact<
      MaiaFeatureNodeHandlerMethod<THandler>,
      Extract<
        HandlerRequestMethod<(typeof NODE_FEATURE_HANDLERS)[THandler]>,
        LocalNodeRequestPayload["method"]
      >
    >,
  ] extends [never]
    ? THandler
    : never;
}[MaiaFeatureNodeHandler];

export const NODE_FEATURE_HANDLER_METHODS_ARE_EXACT: [
  InvalidNodeFeatureHandler,
] extends [never]
  ? true
  : never = true;
