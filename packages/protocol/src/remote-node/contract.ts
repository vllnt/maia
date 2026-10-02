import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  BRIDGE_PROTOCOL as bridgeProtocol,
  bridgeRequestFrameEffectSchema,
  bridgeServerFrameEffectSchema,
  MAX_BRIDGE_FRAME_BYTES as maximumBridgeFrameBytes,
  MAX_BRIDGE_IN_FLIGHT as maximumBridgeInFlight,
} from "./bridge-effect-schema.js";
import {
  MAX_REMOTE_NODE_KEEP_RELEASES as maximumKeep,
  MAX_REMOTE_NODE_WAIT_MS as maximumWaitMs,
  MAX_REMOTE_NODES as maximumNodes,
  MIN_REMOTE_NODE_KEEP_RELEASES as minimumKeep,
  REMOTE_NODE_NAME_PATTERN as namePattern,
  REMOTE_NODE_PATH_PATTERN as pathPattern,
  REMOTE_NODE_SCHEMA_VERSION as schemaVersion,
  REMOTE_NODE_SSH_HOST_PATTERN as sshHostPattern,
  remoteNodeInstallConfirmParametersEffectSchema,
  remoteNodeInstallPreviewParametersEffectSchema,
  remoteNodeListParametersEffectSchema,
  remoteNodeProbeParametersEffectSchema,
  remoteNodeRemoveConfirmParametersEffectSchema,
  remoteNodeRemovePreviewParametersEffectSchema,
} from "./request-effect-schema.js";
import {
  REMOTE_NODE_AGGREGATE_TYPE as aggregateType,
  remoteNodeBlockerEffectSchema,
  remoteNodeExecutorEffectSchema,
  remoteNodeHostFactsEffectSchema,
  remoteNodeInstallConfirmResultEffectSchema,
  remoteNodeInstallPlanEffectSchema,
  remoteNodeInstallPreviewResultEffectSchema,
  remoteNodeListResultEffectSchema,
  remoteNodeProbeResultEffectSchema,
  remoteNodeRecordEffectSchema,
  remoteNodeRemoveConfirmResultEffectSchema,
  remoteNodeRemovePreviewResultEffectSchema,
} from "./result-effect-schema.js";

const make = makeEffectRuntimeSchema;

export const remoteNodeExecutorSchema = make(remoteNodeExecutorEffectSchema);
export type RemoteNodeExecutor = InferRuntimeSchema<
  typeof remoteNodeExecutorSchema
>;
export const remoteNodeBlockerSchema = make(remoteNodeBlockerEffectSchema);
export type RemoteNodeBlocker = InferRuntimeSchema<
  typeof remoteNodeBlockerSchema
>;
export const remoteNodeHostFactsSchema = make(remoteNodeHostFactsEffectSchema);
export type RemoteNodeHostFacts = InferRuntimeSchema<
  typeof remoteNodeHostFactsSchema
>;
export const remoteNodeInstallPlanSchema = make(
  remoteNodeInstallPlanEffectSchema,
);
export type RemoteNodeInstallPlan = InferRuntimeSchema<
  typeof remoteNodeInstallPlanSchema
>;
export const remoteNodeRecordSchema = make(remoteNodeRecordEffectSchema);
export type RemoteNodeRecord = InferRuntimeSchema<
  typeof remoteNodeRecordSchema
>;
export const remoteNodeProbeParametersSchema = make(
  remoteNodeProbeParametersEffectSchema,
);
export type RemoteNodeProbeParameters = InferRuntimeSchema<
  typeof remoteNodeProbeParametersSchema
>;
export const remoteNodeProbeResultSchema = make(
  remoteNodeProbeResultEffectSchema,
);
export type RemoteNodeProbeResult = InferRuntimeSchema<
  typeof remoteNodeProbeResultSchema
>;
export const remoteNodeInstallPreviewParametersSchema = make(
  remoteNodeInstallPreviewParametersEffectSchema,
);
export type RemoteNodeInstallPreviewParameters = InferRuntimeSchema<
  typeof remoteNodeInstallPreviewParametersSchema
>;
export const remoteNodeInstallPreviewResultSchema = make(
  remoteNodeInstallPreviewResultEffectSchema,
);
export type RemoteNodeInstallPreviewResult = InferRuntimeSchema<
  typeof remoteNodeInstallPreviewResultSchema
>;
export const remoteNodeInstallConfirmParametersSchema = make(
  remoteNodeInstallConfirmParametersEffectSchema,
);
export type RemoteNodeInstallConfirmParameters = InferRuntimeSchema<
  typeof remoteNodeInstallConfirmParametersSchema
>;
export const remoteNodeInstallConfirmResultSchema = make(
  remoteNodeInstallConfirmResultEffectSchema,
);
export type RemoteNodeInstallConfirmResult = InferRuntimeSchema<
  typeof remoteNodeInstallConfirmResultSchema
>;
export const remoteNodeListParametersSchema = make(
  remoteNodeListParametersEffectSchema,
);
export type RemoteNodeListParameters = InferRuntimeSchema<
  typeof remoteNodeListParametersSchema
>;
export const remoteNodeListResultSchema = make(
  remoteNodeListResultEffectSchema,
);
export type RemoteNodeListResult = InferRuntimeSchema<
  typeof remoteNodeListResultSchema
>;
export const remoteNodeRemovePreviewParametersSchema = make(
  remoteNodeRemovePreviewParametersEffectSchema,
);
export type RemoteNodeRemovePreviewParameters = InferRuntimeSchema<
  typeof remoteNodeRemovePreviewParametersSchema
>;
export const remoteNodeRemovePreviewResultSchema = make(
  remoteNodeRemovePreviewResultEffectSchema,
);
export type RemoteNodeRemovePreviewResult = InferRuntimeSchema<
  typeof remoteNodeRemovePreviewResultSchema
>;
export const remoteNodeRemoveConfirmParametersSchema = make(
  remoteNodeRemoveConfirmParametersEffectSchema,
);
export type RemoteNodeRemoveConfirmParameters = InferRuntimeSchema<
  typeof remoteNodeRemoveConfirmParametersSchema
>;
export const remoteNodeRemoveConfirmResultSchema = make(
  remoteNodeRemoveConfirmResultEffectSchema,
);
export type RemoteNodeRemoveConfirmResult = InferRuntimeSchema<
  typeof remoteNodeRemoveConfirmResultSchema
>;

export const bridgeRequestFrameSchema = make(bridgeRequestFrameEffectSchema);
export type BridgeRequestFrame = InferRuntimeSchema<
  typeof bridgeRequestFrameSchema
>;
export const bridgeServerFrameSchema = make(bridgeServerFrameEffectSchema);
export type BridgeServerFrame = InferRuntimeSchema<
  typeof bridgeServerFrameSchema
>;

// Keep public declarations independent of the private Effect schema modules.
export const BRIDGE_PROTOCOL: "maia.node.stdio/v1" = bridgeProtocol;
export const MAX_BRIDGE_FRAME_BYTES: number = maximumBridgeFrameBytes;
export const MAX_BRIDGE_IN_FLIGHT: number = maximumBridgeInFlight;
export const MAX_REMOTE_NODES: number = maximumNodes;
export const MAX_REMOTE_NODE_WAIT_MS: number = maximumWaitMs;
export const MAX_REMOTE_NODE_KEEP_RELEASES: number = maximumKeep;
export const MIN_REMOTE_NODE_KEEP_RELEASES: number = minimumKeep;
export const REMOTE_NODE_AGGREGATE_TYPE: "remote_node" = aggregateType;
export const REMOTE_NODE_NAME_PATTERN: RegExp = namePattern;
export const REMOTE_NODE_PATH_PATTERN: RegExp = pathPattern;
export const REMOTE_NODE_SCHEMA_VERSION: "maia.remote-node/v1" = schemaVersion;
export const REMOTE_NODE_SSH_HOST_PATTERN: RegExp = sshHostPattern;
