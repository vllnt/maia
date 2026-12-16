import { AGENTS_FEATURE } from "../agents/index.js";
import { APPROVAL_FEATURE } from "../approval/index.js";
import { BOARD_FEATURE } from "../board/index.js";
import { BROWSER_FEATURE } from "../browser/index.js";
import { RECEIPT_FEATURE } from "../command-receipt/index.js";
import { CONNECTION_FEATURE } from "../connection/index.js";
import { PORTFOLIO_FEATURE } from "../container/index.js";
import { DISCOVERY_FEATURE } from "../discovery/index.js";
import { EDITOR_FEATURE } from "../editor/index.js";
import { EVENT_FEATURE } from "../event/index.js";
import { EXECUTION_FEATURE } from "../execution/index.js";
import { GITHUB_FEATURE } from "../github/index.js";
import { GOAL_FEATURE } from "../goal/index.js";
import { HARNESS_INSTALL_FEATURE } from "../harness/install/index.js";
import { HARNESS_INSTALLED_FEATURE } from "../harness/installed/index.js";
import { HOLD_FEATURE } from "../hold/index.js";
import { INBOX_FEATURE } from "../inbox/index.js";
import { INTEGRATION_AUTHORIZATION_FEATURE } from "../integration-authorization/index.js";
import { INTERACTION_FEATURE } from "../interaction/index.js";
import { INVOCATION_CONTEXT_FEATURE } from "../invocation-context/index.js";
import type {
  AGENT_REQUEST_OPERATION_IDS,
  LocalNodeRequestMethod,
} from "../local-node/node-api/index.js";
import { MCP_SERVERS_FEATURE } from "../mcp-servers/index.js";
import { MIGRATION_FEATURE } from "../migration/index.js";
import { NODE_SNAPSHOT_FEATURE } from "../node-snapshot/index.js";
import { NODE_UPDATE_FEATURE } from "../node-update/index.js";
import { RUN_FEATURE } from "../orchestration/index.js";
import { PAIRING_FEATURE } from "../pairing/index.js";
import { PORT_LEASE_FEATURE } from "../port-lease/index.js";
import { PRESENTATION_FEATURE } from "../presentation/index.js";
import { PRINCIPAL_FEATURE } from "../principal/index.js";
import { PROJECT_LINKS_FEATURE } from "../project-links/index.js";
import { PROJECT_PAGE_FEATURE } from "../project-page/index.js";
import { PROJECT_WORKSPACE_FEATURE } from "../project-workspace/index.js";
import { PROVIDER_FEATURE } from "../provider/index.js";
import { REACH_FEATURE } from "../reach/index.js";
import { REFERENCE_FEATURE } from "../reference/index.js";
import { REMOTE_NODE_FEATURE } from "../remote-node/index.js";
import { ROUTINE_FEATURE } from "../routine/index.js";
import { RUN_LEDGER_FEATURE } from "../run-ledger/index.js";
import { RUNTIME_FEATURE } from "../runtime/index.js";
import { SECRET_FEATURE } from "../secret/index.js";
import { SESSION_FEATURE } from "../session/index.js";
import { SESSION_COMMAND_FEATURE } from "../session-command/index.js";
import { PROJECT_GUARD_FEATURE } from "../session-guard/index.js";
import { SESSION_TOOL_FEATURE } from "../session-tool/index.js";
import { SKILLS_SYNC_FEATURE } from "../skills-sync/index.js";
import { SOURCE_CONTROL_FEATURE } from "../source-control/index.js";
import { TEAM_WORKSPACE_FEATURE } from "../team-workspace/index.js";
import { TERMINAL_FEATURE } from "../terminal/index.js";
import { TOOL_RULES_FEATURE } from "../tool-rules/index.js";
import { TRIGGER_FEATURE } from "../trigger/index.js";
import { VOICE_FEATURE } from "../voice/index.js";
import { WEBHOOKS_FEATURE } from "../webhooks/index.js";

import type {
  MaiaFeatureAgentExposure,
  MaiaFeatureDescriptor,
  MaiaFeatureSdkBinding,
} from "./descriptor/index.js";
import { NODE_STATUS_FEATURE } from "./node-status.js";

export {
  VOICE_FEATURE,
  VOICE_FEATURE_OPERATIONS,
  VOICE_FEATURE_SCHEMA_VERSION,
} from "../voice/index.js";
export {
  MAIA_FEATURE_REGISTRY_SCHEMA_VERSION,
  type MaiaFeatureAgentExposure,
  type MaiaFeatureCoordinatorTool,
  type MaiaFeatureDescriptor,
  type MaiaFeatureExposurePolicy,
  type MaiaFeatureOperationDescriptor,
  type MaiaFeaturePrimitive,
  type MaiaFeatureRiskPolicy,
  type MaiaFeatureSdkBinding,
  type MaiaFeatureSessionTool,
  type MaiaFeatureSourceReference,
  type MaiaFeatureVoiceActionBinding,
} from "./descriptor/index.js";

/**
 * Every feature, in registration order. Annotated by reference so
 * declarations name each feature instead of copying it; TypeScript rejects a
 * value that differs from this list.
 */
type RegisteredFeatures = readonly [
  typeof VOICE_FEATURE,
  typeof PORTFOLIO_FEATURE,
  typeof SESSION_FEATURE,
  typeof RECEIPT_FEATURE,
  typeof PROJECT_WORKSPACE_FEATURE,
  typeof CONNECTION_FEATURE,
  typeof INTERACTION_FEATURE,
  typeof APPROVAL_FEATURE,
  typeof RUN_FEATURE,
  typeof PRESENTATION_FEATURE,
  typeof TERMINAL_FEATURE,
  typeof DISCOVERY_FEATURE,
  typeof REMOTE_NODE_FEATURE,
  typeof NODE_STATUS_FEATURE,
  typeof PROJECT_GUARD_FEATURE,
  typeof PORT_LEASE_FEATURE,
  typeof RUN_LEDGER_FEATURE,
  typeof REFERENCE_FEATURE,
  typeof MIGRATION_FEATURE,
  typeof EVENT_FEATURE,
  typeof TEAM_WORKSPACE_FEATURE,
  typeof AGENTS_FEATURE,
  typeof ROUTINE_FEATURE,
  typeof WEBHOOKS_FEATURE,
  typeof REACH_FEATURE,
  typeof PAIRING_FEATURE,
  typeof PRINCIPAL_FEATURE,
  typeof EXECUTION_FEATURE,
  typeof HARNESS_INSTALL_FEATURE,
  typeof HARNESS_INSTALLED_FEATURE,
  typeof RUNTIME_FEATURE,
  typeof HOLD_FEATURE,
  typeof INTEGRATION_AUTHORIZATION_FEATURE,
  typeof INVOCATION_CONTEXT_FEATURE,
  typeof PROVIDER_FEATURE,
  typeof GITHUB_FEATURE,
  typeof GOAL_FEATURE,
  typeof INBOX_FEATURE,
  typeof NODE_SNAPSHOT_FEATURE,
  typeof NODE_UPDATE_FEATURE,
  typeof BOARD_FEATURE,
  typeof SKILLS_SYNC_FEATURE,
  typeof SECRET_FEATURE,
  typeof SESSION_COMMAND_FEATURE,
  typeof PROJECT_PAGE_FEATURE,
  typeof SESSION_TOOL_FEATURE,
  typeof BROWSER_FEATURE,
  typeof SOURCE_CONTROL_FEATURE,
  typeof MCP_SERVERS_FEATURE,
  typeof EDITOR_FEATURE,
  typeof TRIGGER_FEATURE,
  typeof PROJECT_LINKS_FEATURE,
  typeof TOOL_RULES_FEATURE,
];

export const MAIA_FEATURE_REGISTRY: RegisteredFeatures = [
  VOICE_FEATURE,
  PORTFOLIO_FEATURE,
  SESSION_FEATURE,
  RECEIPT_FEATURE,
  PROJECT_WORKSPACE_FEATURE,
  CONNECTION_FEATURE,
  INTERACTION_FEATURE,
  APPROVAL_FEATURE,
  RUN_FEATURE,
  PRESENTATION_FEATURE,
  TERMINAL_FEATURE,
  DISCOVERY_FEATURE,
  REMOTE_NODE_FEATURE,
  NODE_STATUS_FEATURE,
  PROJECT_GUARD_FEATURE,
  PORT_LEASE_FEATURE,
  RUN_LEDGER_FEATURE,
  REFERENCE_FEATURE,
  MIGRATION_FEATURE,
  EVENT_FEATURE,
  TEAM_WORKSPACE_FEATURE,
  AGENTS_FEATURE,
  ROUTINE_FEATURE,
  WEBHOOKS_FEATURE,
  REACH_FEATURE,
  PAIRING_FEATURE,
  PRINCIPAL_FEATURE,
  EXECUTION_FEATURE,
  HARNESS_INSTALL_FEATURE,
  HARNESS_INSTALLED_FEATURE,
  RUNTIME_FEATURE,
  HOLD_FEATURE,
  INTEGRATION_AUTHORIZATION_FEATURE,
  INVOCATION_CONTEXT_FEATURE,
  PROVIDER_FEATURE,
  GITHUB_FEATURE,
  GOAL_FEATURE,
  INBOX_FEATURE,
  NODE_SNAPSHOT_FEATURE,
  NODE_UPDATE_FEATURE,
  BOARD_FEATURE,
  SKILLS_SYNC_FEATURE,
  SECRET_FEATURE,
  SESSION_COMMAND_FEATURE,
  PROJECT_PAGE_FEATURE,
  SESSION_TOOL_FEATURE,
  BROWSER_FEATURE,
  SOURCE_CONTROL_FEATURE,
  MCP_SERVERS_FEATURE,
  EDITOR_FEATURE,
  TRIGGER_FEATURE,
  PROJECT_LINKS_FEATURE,
  TOOL_RULES_FEATURE,
] as const satisfies readonly MaiaFeatureDescriptor[];

export type MaiaRegisteredFeature = RegisteredFeatures[number];
export type MaiaRegisteredFeatureId = MaiaRegisteredFeature["id"];
export type MaiaRegisteredFeatureOperation =
  MaiaRegisteredFeature["operations"][number];

/** Every registered operation, in registration order, derived from the features. */
export const MAIA_FEATURE_OPERATIONS: readonly MaiaRegisteredFeatureOperation[] =
  MAIA_FEATURE_REGISTRY.flatMap(
    (feature): readonly MaiaRegisteredFeatureOperation[] => feature.operations,
  );

export type MaiaFeatureOperationMethod =
  MaiaRegisteredFeatureOperation["method"];
export type MaiaFeatureNodeHandler =
  MaiaRegisteredFeatureOperation["nodeHandler"];
export type MaiaFeatureNodeHandlerMethod<
  THandler extends MaiaFeatureNodeHandler,
> = Extract<
  MaiaRegisteredFeatureOperation,
  { readonly nodeHandler: THandler }
>["method"];

export type MaiaFeatureSdkBindingCatalog = {
  readonly [
    TOperation in MaiaRegisteredFeatureOperation as TOperation["method"]
  ]: TOperation["sdk"] extends MaiaFeatureSdkBinding
    ? TOperation["sdk"]
    : never;
};

export const isMaiaFeatureNodeHandlerMethod = <
  const THandler extends MaiaFeatureNodeHandler,
>(
  handler: THandler,
  method: LocalNodeRequestMethod,
): method is MaiaFeatureNodeHandlerMethod<THandler> =>
  MAIA_FEATURE_OPERATIONS.some(
    (operation) =>
      operation.nodeHandler === handler && operation.method === method,
  );

const AGENT_EXPOSURE_BY_METHOD: ReadonlyMap<
  LocalNodeRequestMethod,
  MaiaFeatureAgentExposure
> = new Map(
  MAIA_FEATURE_OPERATIONS.map(({ method, projections }) => [
    method,
    projections.agent,
  ]),
);

/** The Agent exposure the registry records for a request method. */
export const agentExposureOf = (
  method: LocalNodeRequestMethod,
): MaiaFeatureAgentExposure => {
  const exposure = AGENT_EXPOSURE_BY_METHOD.get(method);
  if (exposure === undefined)
    throw new Error(`The feature registry has no entry for ${method}.`);
  return exposure;
};

type AgentEligibleMethod = Extract<
  MaiaRegisteredFeatureOperation,
  {
    readonly projections: {
      readonly agent: { readonly access: "eligible" };
    };
  }
>["method"];
type AgentRequestOperationId = (typeof AGENT_REQUEST_OPERATION_IDS)[number];

/** `AGENT_REQUEST_OPERATION_IDS` holds every eligible method, and no other. */
export const agentRequestListMatchesRegistry: [
  Exclude<AgentEligibleMethod, AgentRequestOperationId>,
  Exclude<AgentRequestOperationId, AgentEligibleMethod>,
] extends [never, never]
  ? true
  : never = true;
