import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  BRIDGE_PROTOCOL as bridgeProtocol,
  bridgeClientFrameEffectSchema,
  bridgeRequestFrameEffectSchema,
  bridgeServerFrameEffectSchema,
  MAX_BRIDGE_FRAME_BYTES as maximumBridgeFrameBytes,
  MAX_BRIDGE_IN_FLIGHT as maximumBridgeInFlight,
  MAX_BRIDGE_STREAMS as maximumBridgeStreams,
} from "./bridge-effect-schema.js";
import {
  MAX_REMOTE_NODE_KEEP_RELEASES as maximumKeep,
  MAX_REMOTE_NODE_WAIT_MS as maximumWaitMs,
  MAX_REMOTE_NODES as maximumNodes,
  MIN_REMOTE_NODE_KEEP_RELEASES as minimumKeep,
  REMOTE_NODE_NAME_PATTERN as namePattern,
  REMOTE_NODE_PATH_PATTERN as pathPattern,
  REMOTE_NODE_REAL_PATH_PATTERN as realPathPattern,
  REMOTE_NODE_SCHEMA_VERSION as schemaVersion,
  REMOTE_NODE_SSH_HOST_PATTERN as sshHostPattern,
  remoteNodeInstallConfirmParametersEffectSchema,
  remoteNodeInstallPreviewParametersEffectSchema,
  remoteNodeListParametersEffectSchema,
  remoteNodeRegisterConfirmParametersEffectSchema,
  remoteNodeRegisterPreviewParametersEffectSchema,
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
  remoteNodeRecordEffectSchema,
  remoteNodeRegisterConfirmResultEffectSchema,
  remoteNodeRegisterPlanEffectSchema,
  remoteNodeRegisterPreviewResultEffectSchema,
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
export const remoteNodeRegisterPlanSchema = make(
  remoteNodeRegisterPlanEffectSchema,
);
export type RemoteNodeRegisterPlan = InferRuntimeSchema<
  typeof remoteNodeRegisterPlanSchema
>;
export const remoteNodeRegisterPreviewParametersSchema = make(
  remoteNodeRegisterPreviewParametersEffectSchema,
);
export type RemoteNodeRegisterPreviewParameters = InferRuntimeSchema<
  typeof remoteNodeRegisterPreviewParametersSchema
>;
export const remoteNodeRegisterPreviewResultSchema = make(
  remoteNodeRegisterPreviewResultEffectSchema,
);
export type RemoteNodeRegisterPreviewResult = InferRuntimeSchema<
  typeof remoteNodeRegisterPreviewResultSchema
>;
export const remoteNodeRegisterConfirmParametersSchema = make(
  remoteNodeRegisterConfirmParametersEffectSchema,
);
export type RemoteNodeRegisterConfirmParameters = InferRuntimeSchema<
  typeof remoteNodeRegisterConfirmParametersSchema
>;
export const remoteNodeRegisterConfirmResultSchema = make(
  remoteNodeRegisterConfirmResultEffectSchema,
);
export type RemoteNodeRegisterConfirmResult = InferRuntimeSchema<
  typeof remoteNodeRegisterConfirmResultSchema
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
export const bridgeClientFrameSchema = make(bridgeClientFrameEffectSchema);
export type BridgeClientFrame = InferRuntimeSchema<
  typeof bridgeClientFrameSchema
>;
export const bridgeServerFrameSchema = make(bridgeServerFrameEffectSchema);
export type BridgeServerFrame = InferRuntimeSchema<
  typeof bridgeServerFrameSchema
>;

/**
 * Why the registry refuses a register beyond install's own refusals (a
 * taken name is `storage_conflict`, ssh or a bridge that never greets is
 * `transport_failed`): the Node greets as another profile than the one
 * asked, another name already holds the same Node, or another Node greets
 * at confirmation than at preview.
 */
export const REMOTE_NODE_ERROR_CODES = [
  "node_already_registered",
  "node_changed",
  "profile_mismatch",
] as const;
export type RemoteNodeErrorCode = (typeof REMOTE_NODE_ERROR_CODES)[number];

// Keep public declarations independent of the private Effect schema modules.
export const BRIDGE_PROTOCOL: "maia.node.stdio/v1" = bridgeProtocol;
export const MAX_BRIDGE_FRAME_BYTES: number = maximumBridgeFrameBytes;
export const MAX_BRIDGE_IN_FLIGHT: number = maximumBridgeInFlight;
export const MAX_BRIDGE_STREAMS: number = maximumBridgeStreams;
export const MAX_REMOTE_NODES: number = maximumNodes;
export const MAX_REMOTE_NODE_WAIT_MS: number = maximumWaitMs;
export const MAX_REMOTE_NODE_KEEP_RELEASES: number = maximumKeep;
export const MIN_REMOTE_NODE_KEEP_RELEASES: number = minimumKeep;
export const REMOTE_NODE_AGGREGATE_TYPE: "remote_node" = aggregateType;
export const REMOTE_NODE_NAME_PATTERN: RegExp = namePattern;
export const REMOTE_NODE_PATH_PATTERN: RegExp = pathPattern;
export const REMOTE_NODE_REAL_PATH_PATTERN: RegExp = realPathPattern;
export const REMOTE_NODE_SCHEMA_VERSION: "maia.remote-node/v1" = schemaVersion;
export const REMOTE_NODE_SSH_HOST_PATTERN: RegExp = sshHostPattern;
