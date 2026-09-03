import * as Schema from "effect/Schema";

import {
  receiptGetParametersEffectSchema,
  receiptGetResultEffectSchema,
  receiptListParametersEffectSchema,
  receiptListResultEffectSchema,
} from "../command-receipt/effect-schema.js";
import {
  protocolErrorEnvelopeEffectSchema,
  protocolIdentifierEffectSchema,
  protocolVersionEffectSchema,
} from "../envelope-effect-schema.js";
import {
  executionRequestPayloadEffectSchema,
  executionSuccessResultEffectSchema,
} from "../execution/effect-schema.js";
import {
  executionRelocationRequestPayloadEffectSchema,
  executionRelocationSuccessResultEffectSchema,
} from "../execution/relocation-operation-effect-schema.js";
import {
  executionWorktreeRequestPayloadEffectSchema,
  executionWorktreeSuccessResultEffectSchema,
} from "../execution/worktree-operation-effect-schema.js";
import {
  installedHarnessListResultEffectSchema,
  installedHarnessRequestPayloadEffectSchema,
} from "../harness/installed/effect-schema.js";
import {
  integrationAuthorizationRequestPayloadEffectSchema,
  integrationAuthorizationSuccessResultEffectSchema,
} from "../integration-authorization/effect-schema.js";
import {
  invocationContextRequestPayloadEffectSchema,
  invocationContextSuccessResultEffectSchema,
} from "../invocation-context/effect-schema.js";
import {
  orchestrationRequestPayloadEffectSchema,
  orchestrationSuccessResultEffectSchema,
} from "../orchestration/effect-schema.js";
import {
  projectWorkspaceRequestPayloadEffectSchema,
  projectWorkspaceSuccessResultEffectSchema,
} from "../project-workspace/effect-schema.js";
import {
  providerPoolListResultEffectSchema,
  providerRequestPayloadEffectSchema,
} from "../provider/effect-schema.js";
import {
  runtimeProbeResultEffectSchema,
  runtimeRequestPayloadEffectSchema,
} from "../runtime/effect-schema.js";
import {
  sessionRequestPayloadEffectSchema,
  sessionSuccessResultEffectSchema,
} from "../session/effect-schema.js";
import {
  terminalRequestPayloadEffectSchema,
  terminalSuccessResultEffectSchema,
} from "../terminal/effect-schema.js";
import {
  turnRequestPayloadEffectSchema,
  turnSuccessResultEffectSchema,
} from "../turn/effect-schema.js";
import {
  voiceRequestPayloadEffectSchema,
  voiceSuccessResultEffectSchema,
} from "../voice/effect-schema.js";

import {
  LOCAL_NODE_CONNECTION_DESCRIPTOR_VERSION,
  LOCAL_NODE_TOKEN_LENGTH,
} from "./policy.js";

export const localNodeLifecycleEffectSchema = Schema.Literals([
  "starting",
  "ready",
  "draining",
  "stopped",
  "failed",
]);

export const localNodeOperationErrorCodeEffectSchema = Schema.Literals([
  "deadline_exceeded",
  "outcome_unknown",
  "saturated",
]);

const emptyParametersEffectSchema = Schema.Record(Schema.String, Schema.Never);

export const localNodeRequestPayloadEffectSchema = Schema.Union([
  executionRequestPayloadEffectSchema,
  executionRelocationRequestPayloadEffectSchema,
  executionWorktreeRequestPayloadEffectSchema,
  integrationAuthorizationRequestPayloadEffectSchema,
  invocationContextRequestPayloadEffectSchema,
  installedHarnessRequestPayloadEffectSchema,
  Schema.Struct({
    method: Schema.Literal("node.status"),
    parameters: emptyParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("node.shutdown"),
    parameters: emptyParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("monitor.bootstrap.create"),
    parameters: emptyParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("receipt.get"),
    parameters: receiptGetParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("receipt.list"),
    parameters: receiptListParametersEffectSchema,
  }),
  orchestrationRequestPayloadEffectSchema,
  projectWorkspaceRequestPayloadEffectSchema,
  providerRequestPayloadEffectSchema,
  runtimeRequestPayloadEffectSchema,
  sessionRequestPayloadEffectSchema,
  terminalRequestPayloadEffectSchema,
  turnRequestPayloadEffectSchema,
  voiceRequestPayloadEffectSchema,
]);

export const localNodeRequestEnvelopeEffectSchema = Schema.Struct({
  correlationId: Schema.optional(protocolIdentifierEffectSchema),
  kind: Schema.Literal("request"),
  messageId: protocolIdentifierEffectSchema,
  payload: localNodeRequestPayloadEffectSchema,
  protocolVersion: protocolVersionEffectSchema,
});

export const localNodeTokenEffectSchema = Schema.String.check(
  Schema.isLengthBetween(LOCAL_NODE_TOKEN_LENGTH, LOCAL_NODE_TOKEN_LENGTH),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/u),
);

export const localNodeAuthenticationEffectSchema = Schema.Struct({
  scheme: Schema.Literal("maia.local.bearer/v1"),
  token: localNodeTokenEffectSchema,
});

export const localNodeInvocationAuthenticationEffectSchema = Schema.Struct({
  credential: Schema.String.check(
    Schema.isLengthBetween(43, 43),
    Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u),
  ),
  scheme: Schema.Literal("maia.invocation-attachment/v1"),
});

export const localNodeAuthenticatedRequestEffectSchema = Schema.Struct({
  authentication: localNodeAuthenticationEffectSchema,
  invocationAuthentication: Schema.optional(
    localNodeInvocationAuthenticationEffectSchema,
  ),
  request: localNodeRequestEnvelopeEffectSchema,
});

const localNodeTimestampEffectSchema = Schema.String.check(
  Schema.isLengthBetween(20, 64),
);

export const localNodeInstanceEffectSchema = Schema.Struct({
  instanceId: protocolIdentifierEffectSchema,
  lifecycle: localNodeLifecycleEffectSchema,
  pid: Schema.Int.check(Schema.isGreaterThan(0)),
  profile: protocolIdentifierEffectSchema,
  startedAt: localNodeTimestampEffectSchema,
});

const processResourceCountEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(128),
);

const processResourceCapabilityEffectSchema = Schema.Union([
  Schema.Struct({
    hardLimitEnforcement: Schema.Literal("unavailable"),
    metricSampling: Schema.Literal("host_sampled"),
    mode: Schema.Literal("macos_cooperative"),
    observedPressureTermination: Schema.Literal("disabled"),
    releaseQualified: Schema.Literal(false),
    sourceCandidate: Schema.Literal(true),
  }),
  Schema.Struct({
    hardLimitEnforcement: Schema.Literal("unavailable"),
    metricSampling: Schema.Literal("unavailable"),
    mode: Schema.Literal("unavailable"),
    observedPressureTermination: Schema.Literal("disabled"),
    releaseQualified: Schema.Literal(false),
    sourceCandidate: Schema.Literal(false),
  }),
]);

const processResourceObservedValueEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);

const processResourceObservedMetricEffectSchema = Schema.Struct({
  availableTrees: processResourceCountEffectSchema,
  budget: Schema.Literals([
    "declared_per_tree_limit",
    "unavailable_not_declared",
  ]),
  maximumValue: Schema.optional(processResourceObservedValueEffectSchema),
  state: Schema.Literals(["available", "partial", "unavailable"]),
  unavailableTrees: processResourceCountEffectSchema,
  warningTrees: processResourceCountEffectSchema,
});

const processResourceObservationsEffectSchema = Schema.Struct({
  cpuTimeMilliseconds: processResourceObservedMetricEffectSchema,
  fileDescriptorCount: processResourceObservedMetricEffectSchema,
  ioReadBytes: processResourceObservedMetricEffectSchema,
  ioWriteBytes: processResourceObservedMetricEffectSchema,
  observedPeakRssBytes: processResourceObservedMetricEffectSchema,
  processCount: processResourceObservedMetricEffectSchema,
  rssBytes: processResourceObservedMetricEffectSchema,
  treeCount: processResourceCountEffectSchema,
});

const localNodeProcessResourcesStructEffectSchema = Schema.Struct({
  activeTrees: processResourceCountEffectSchema,
  admission: Schema.Struct({
    availableTrees: processResourceCountEffectSchema,
    capacity: processResourceCountEffectSchema,
    queuedSpawns: Schema.Literal(0),
    state: Schema.Literals([
      "available",
      "degraded",
      "pressured",
      "saturated",
      "unavailable",
    ]),
    usedTrees: processResourceCountEffectSchema,
  }),
  capability: processResourceCapabilityEffectSchema,
  cleanupUnknownTrees: processResourceCountEffectSchema,
  fencedTrees: processResourceCountEffectSchema,
  nextStep: Schema.Literals([
    "close_idle_terminal",
    "inspect_cleanup_unknown",
    "inspect_observed_pressure",
    "none",
    "verify_native_host",
  ]),
  observations: processResourceObservationsEffectSchema,
  pressure: Schema.Literals([
    "admission_degraded",
    "cleanup_unknown",
    "healthy",
    "observed_pressure",
    "warning",
  ]),
  supervision: Schema.Struct({
    trackedTrees: processResourceCountEffectSchema,
    watcherFibers: processResourceCountEffectSchema,
  }),
});

type ProcessResourceObservedMetric =
  (typeof localNodeProcessResourcesStructEffectSchema.Type)["observations"]["cpuTimeMilliseconds"];

const processResourceMetricIsConsistent = (
  metric: ProcessResourceObservedMetric,
  treeCount: number,
): boolean => {
  let expectedState: ProcessResourceObservedMetric["state"] = "partial";
  if (metric.availableTrees === 0) expectedState = "unavailable";
  else if (metric.unavailableTrees === 0) expectedState = "available";

  return (
    metric.availableTrees + metric.unavailableTrees === treeCount &&
    metric.warningTrees <= metric.availableTrees &&
    (metric.availableTrees === 0) === (metric.maximumValue === undefined) &&
    metric.state === expectedState
  );
};

const processResourceProjectionIsConsistent = (
  value: typeof localNodeProcessResourcesStructEffectSchema.Type,
): boolean => {
  const observedMetrics = [
    value.observations.cpuTimeMilliseconds,
    value.observations.fileDescriptorCount,
    value.observations.ioReadBytes,
    value.observations.ioWriteBytes,
    value.observations.observedPeakRssBytes,
    value.observations.processCount,
    value.observations.rssBytes,
  ];
  return (
    value.admission.usedTrees + value.admission.availableTrees ===
      value.admission.capacity &&
    value.supervision.trackedTrees <= value.admission.usedTrees &&
    value.activeTrees + value.cleanupUnknownTrees ===
      value.supervision.trackedTrees &&
    value.fencedTrees <= value.cleanupUnknownTrees &&
    value.supervision.watcherFibers <= value.supervision.trackedTrees &&
    value.observations.treeCount === value.supervision.trackedTrees &&
    observedMetrics.every((metric) =>
      processResourceMetricIsConsistent(metric, value.observations.treeCount),
    )
  );
};

const localNodeProcessResourcesEffectSchema =
  localNodeProcessResourcesStructEffectSchema.check(
    Schema.makeFilter(processResourceProjectionIsConsistent, {
      expected: "a consistent bounded process-resource health projection",
    }),
  );

export const localNodeStatusResultEffectSchema = Schema.Struct({
  ...localNodeInstanceEffectSchema.fields,
  method: Schema.Literal("node.status"),
  processResources: localNodeProcessResourcesEffectSchema,
  storage: Schema.Struct({
    integrity: Schema.Literal("ok"),
    journalMode: Schema.Literal("wal"),
    schemaTag: Schema.String.check(
      Schema.isLengthBetween(20, 64),
      Schema.isPattern(/^maia\.node-storage\/v[1-9]\d*$/u),
    ),
    schemaVersion: Schema.Int.check(
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(65_535),
    ),
  }),
});

export const localNodeShutdownResultEffectSchema = Schema.Struct({
  accepted: Schema.Literal(true),
  method: Schema.Literal("node.shutdown"),
});

export const monitorBootstrapCreateResultEffectSchema = Schema.Struct({
  expiresAt: localNodeTimestampEffectSchema,
  instanceId: protocolIdentifierEffectSchema,
  method: Schema.Literal("monitor.bootstrap.create"),
  url: Schema.String.check(
    Schema.isPattern(
      /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/#bootstrap=[A-Za-z0-9_-]{43}$/u,
    ),
  ),
});

export const localNodeSuccessResultEffectSchema = Schema.Union([
  executionSuccessResultEffectSchema,
  executionRelocationSuccessResultEffectSchema,
  executionWorktreeSuccessResultEffectSchema,
  integrationAuthorizationSuccessResultEffectSchema,
  invocationContextSuccessResultEffectSchema,
  installedHarnessListResultEffectSchema,
  localNodeStatusResultEffectSchema,
  localNodeShutdownResultEffectSchema,
  monitorBootstrapCreateResultEffectSchema,
  receiptGetResultEffectSchema,
  receiptListResultEffectSchema,
  orchestrationSuccessResultEffectSchema,
  projectWorkspaceSuccessResultEffectSchema,
  providerPoolListResultEffectSchema,
  runtimeProbeResultEffectSchema,
  sessionSuccessResultEffectSchema,
  terminalSuccessResultEffectSchema,
  turnSuccessResultEffectSchema,
  voiceSuccessResultEffectSchema,
]);

export const localNodeSuccessEnvelopeEffectSchema = Schema.Struct({
  correlationId: Schema.optional(protocolIdentifierEffectSchema),
  kind: Schema.Literal("response"),
  messageId: protocolIdentifierEffectSchema,
  payload: Schema.Struct({
    ok: Schema.Literal(true),
    result: localNodeSuccessResultEffectSchema,
  }),
  protocolVersion: protocolVersionEffectSchema,
});

export const localNodeResponseEnvelopeEffectSchema = Schema.Union([
  localNodeSuccessEnvelopeEffectSchema,
  protocolErrorEnvelopeEffectSchema,
]);

export const localNodeEndpointEffectSchema = Schema.Struct({
  address: Schema.String.check(Schema.isLengthBetween(1, 256)),
  transport: Schema.Literals(["unix", "windows-pipe"]),
});

export const localNodeReadyRecordEffectSchema = Schema.Struct({
  ...localNodeInstanceEffectSchema.fields,
  endpoint: localNodeEndpointEffectSchema,
  kind: Schema.Literal("maia.node.ready"),
  lifecycle: Schema.Literal("ready"),
  protocolVersion: protocolVersionEffectSchema,
});

const localNodeConnectionDescriptorFields = {
  ...localNodeInstanceEffectSchema.fields,
  credentialPath: Schema.String.check(Schema.isLengthBetween(1, 4096)),
  endpoint: localNodeEndpointEffectSchema,
  kind: Schema.Literal("maia.node.connection"),
  lifecycle: Schema.Literal("ready"),
  lifecycleOwner: Schema.Literal("desktop"),
  protocolVersion: protocolVersionEffectSchema,
};

const legacyLocalNodeConnectionDescriptorEffectSchema = Schema.Struct(
  localNodeConnectionDescriptorFields,
);

const versionedLocalNodeConnectionDescriptorEffectSchema = Schema.Struct({
  ...localNodeConnectionDescriptorFields,
  controlEndpoint: localNodeEndpointEffectSchema,
  descriptorVersion: Schema.Literal(LOCAL_NODE_CONNECTION_DESCRIPTOR_VERSION),
});

export const localNodeConnectionDescriptorEffectSchema = Schema.Union([
  legacyLocalNodeConnectionDescriptorEffectSchema,
  versionedLocalNodeConnectionDescriptorEffectSchema,
]);
