import { AGENTS_FEATURE } from "../agents/index.js";
import { APPROVAL_FEATURE } from "../approval/index.js";
import { RECEIPT_FEATURE } from "../command-receipt/index.js";
import { CONNECTION_FEATURE } from "../connection/index.js";
import { PORTFOLIO_FEATURE } from "../container/index.js";
import { DISCOVERY_FEATURE } from "../discovery/index.js";
import { EVENT_FEATURE } from "../event/index.js";
import { GITHUB_FEATURE } from "../github/index.js";
import { GOAL_FEATURE } from "../goal/index.js";
import { INTERACTION_FEATURE } from "../interaction/index.js";
import type { LocalNodeRequestMethod } from "../local-node/node-api/index.js";
import { NODE_UPDATE_FEATURE } from "../node-update/index.js";
import { RUN_FEATURE } from "../orchestration/index.js";
import { PAIRING_FEATURE } from "../pairing/index.js";
import { PORT_LEASE_FEATURE } from "../port-lease/index.js";
import { PRESENTATION_FEATURE } from "../presentation/index.js";
import { PROJECT_WORKSPACE_FEATURE } from "../project-workspace/index.js";
import { REACH_FEATURE } from "../reach/index.js";
import { REFERENCE_FEATURE } from "../reference/index.js";
import { REMOTE_NODE_FEATURE } from "../remote-node/index.js";
import { ROUTINE_FEATURE } from "../routine/index.js";
import { RUN_LEDGER_FEATURE } from "../run-ledger/index.js";
import { SESSION_FEATURE } from "../session/index.js";
import { PROJECT_GUARD_FEATURE } from "../session-guard/index.js";
import { SKILLS_SYNC_FEATURE } from "../skills-sync/index.js";
import { TEAM_WORKSPACE_FEATURE } from "../team-workspace/index.js";
import { TERMINAL_FEATURE } from "../terminal/index.js";
import { VOICE_FEATURE } from "../voice/index.js";
import { WEBHOOKS_FEATURE } from "../webhooks/index.js";

import type {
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
  type MaiaFeatureCoordinatorTool,
  type MaiaFeatureDescriptor,
  type MaiaFeatureExposurePolicy,
  type MaiaFeatureOperationDescriptor,
  type MaiaFeaturePrimitive,
  type MaiaFeatureRiskPolicy,
  type MaiaFeatureSdkBinding,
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
  typeof EVENT_FEATURE,
  typeof TEAM_WORKSPACE_FEATURE,
  typeof AGENTS_FEATURE,
  typeof ROUTINE_FEATURE,
  typeof WEBHOOKS_FEATURE,
  typeof REACH_FEATURE,
  typeof PAIRING_FEATURE,
  typeof GITHUB_FEATURE,
  typeof GOAL_FEATURE,
  typeof NODE_UPDATE_FEATURE,
  typeof SKILLS_SYNC_FEATURE,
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
  EVENT_FEATURE,
  TEAM_WORKSPACE_FEATURE,
  AGENTS_FEATURE,
  ROUTINE_FEATURE,
  WEBHOOKS_FEATURE,
  REACH_FEATURE,
  PAIRING_FEATURE,
  GITHUB_FEATURE,
  GOAL_FEATURE,
  NODE_UPDATE_FEATURE,
  SKILLS_SYNC_FEATURE,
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
