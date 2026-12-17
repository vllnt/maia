import * as Schema from "effect/Schema";

import {
  agentsRequestEffectSchema,
  agentsResultEffectSchema,
} from "../agents/effect-schema.js";
import {
  approvalRequestEffectSchema,
  approvalResultEffectSchema,
} from "../approval/effect-schema.js";
import {
  boardManageRequestEffectSchema,
  boardManageResultEffectSchema,
  boardPlanRequestEffectSchema,
  boardRequestEffectSchema,
  boardResultEffectSchema,
  boardTaskPlanResultEffectSchema,
  boardThreadRequestEffectSchema,
  boardThreadResultEffectSchema,
} from "../board/effect-schema.js";
import {
  browserRequestEffectSchema,
  browserResultEffectSchema,
} from "../browser/effect-schema.js";
import {
  makeReceiptListParametersEffectSchema,
  receiptGetParametersEffectSchema,
  receiptGetResultEffectSchema,
  receiptListResultEffectSchema,
} from "../command-receipt/effect-schema.js";
import {
  connectionRequestEffectSchema,
  connectionResultEffectSchema,
} from "../connection/effect-schema.js";
import {
  containerRequestEffectSchema,
  containerResultEffectSchema,
} from "../container/effect-schema.js";
import {
  discoveryRequestEffectSchema,
  discoveryResultEffectSchema,
} from "../discovery/effect-schema.js";
import {
  editorRequestEffectSchema,
  editorResultEffectSchema,
} from "../editor/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolErrorEffectSchema,
  protocolErrorEnvelopeEffectSchema,
  protocolIdentifierEffectSchema,
  protocolVersionEffectSchema,
} from "../envelope/effect-schema.js";
import {
  eventsReadResultEffectSchema,
  eventsRequestEffectSchema,
} from "../event/effect-schema.js";
import {
  executionRelocationRequestPayloadEffectSchema,
  executionRelocationSuccessResultEffectSchema,
  executionRequestPayloadEffectSchema,
  executionSuccessResultEffectSchema,
  executionWorktreeRequestPayloadEffectSchema,
  executionWorktreeSuccessResultEffectSchema,
} from "../execution/effect-schema.js";
import {
  githubRequestEffectSchema,
  githubResultEffectSchema,
} from "../github/effect-schema.js";
import {
  prMergeRequestEffectSchema,
  prMergeResultEffectSchema,
} from "../github/merge/effect-schema.js";
import {
  goalRequestEffectSchema,
  goalResultEffectSchema,
} from "../goal/effect-schema.js";
import {
  harnessInstallRequestEffectSchema,
  harnessInstallResultEffectSchema,
} from "../harness/install/effect-schema.js";
import {
  installedHarnessListResultEffectSchema,
  installedHarnessRequestPayloadEffectSchema,
} from "../harness/installed/effect-schema.js";
import {
  holdRequestEffectSchema,
  holdResultEffectSchema,
} from "../hold/effect-schema.js";
import {
  inboxRequestEffectSchema,
  inboxResultEffectSchema,
} from "../inbox/effect-schema.js";
import {
  integrationAuthorizationRequestPayloadEffectSchema,
  integrationAuthorizationSuccessResultEffectSchema,
} from "../integration-authorization/effect-schema.js";
import {
  interactionRequestEffectSchema,
  interactionResultEffectSchema,
} from "../interaction/effect-schema.js";
import {
  invocationContextRequestPayloadEffectSchema,
  invocationContextSuccessResultEffectSchema,
} from "../invocation-context/effect-schema.js";
import {
  mcpServersRequestEffectSchema,
  mcpServersResultEffectSchema,
} from "../mcp-servers/effect-schema.js";
import {
  migrationRequestEffectSchema,
  migrationResultEffectSchema,
} from "../migration/effect-schema.js";
import {
  nodeSnapshotRequestEffectSchema,
  nodeSnapshotResultEffectSchema,
} from "../node-snapshot/effect-schema.js";
import {
  nodeUpdateRequestEffectSchema,
  nodeUpdateResultEffectSchema,
} from "../node-update/effect-schema.js";
import {
  orchestrationRequestPayloadEffectSchema,
  orchestrationSuccessResultEffectSchema,
} from "../orchestration/effect-schema.js";
import {
  pairingRequestEffectSchema,
  pairingResultEffectSchema,
} from "../pairing/effect-schema.js";
import {
  portLeaseRequestEffectSchema,
  portLeaseResultEffectSchema,
} from "../port-lease/effect-schema.js";
import {
  presentationRequestEffectSchema,
  presentationResultEffectSchema,
} from "../presentation/effect-schema.js";
import {
  principalRequestEffectSchema,
  principalResultEffectSchema,
} from "../principal/effect-schema.js";
import {
  projectLinksRequestEffectSchema,
  projectLinksResultEffectSchema,
} from "../project-links/effect-schema.js";
import {
  projectPageRequestEffectSchema,
  projectPageResultEffectSchema,
} from "../project-page/effect-schema.js";
import {
  projectWorkspaceRequestPayloadEffectSchema,
  projectWorkspaceSuccessResultEffectSchema,
} from "../project-workspace/effect-schema.js";
import {
  providerPoolListResultEffectSchema,
  providerRequestPayloadEffectSchema,
} from "../provider/effect-schema.js";
import {
  reachRequestEffectSchema,
  reachResultEffectSchema,
} from "../reach/effect-schema.js";
import { isReachBind } from "../reach/index.js";
import {
  referenceRequestEffectSchema,
  referenceResultEffectSchema,
} from "../reference/effect-schema.js";
import {
  remoteNodeRequestEffectSchema,
  remoteNodeResultEffectSchema,
} from "../remote-node/effect-schema.js";
import {
  routineRequestEffectSchema,
  routineResultEffectSchema,
} from "../routine/effect-schema.js";
import {
  runLedgerRequestEffectSchema,
  runLedgerResultEffectSchema,
} from "../run-ledger/effect-schema.js";
import {
  runtimeProbeResultEffectSchema,
  runtimeRequestPayloadEffectSchema,
} from "../runtime/effect-schema.js";
import {
  secretOperationRequestEffectSchema,
  secretOperationResultEffectSchema,
} from "../secret/effect-schema.js";
import {
  sessionBackgroundRequestEffectSchema,
  sessionBackgroundResultEffectSchema,
} from "../session/background/effect-schema.js";
import {
  sessionCheckpointRequestEffectSchema,
  sessionCheckpointResultEffectSchema,
} from "../session/checkpoint/effect-schema.js";
import {
  sessionDefaultsShowRequestEffectSchema,
  sessionDefaultsShowResultEffectSchema,
} from "../session/defaults/effect-schema.js";
import {
  agentPermissionRequestEffectSchema,
  agentPermissionResultEffectSchema,
  sessionRequestPayloadEffectSchema,
  sessionSuccessResultEffectSchema,
} from "../session/effect-schema.js";
import {
  sessionSpawnCapsRequestEffectSchema,
  sessionSpawnCapsResultEffectSchema,
  sessionSpawnRecordRequestEffectSchema,
  sessionSpawnRecordResultEffectSchema,
} from "../session/effect-schema.js";
import { sessionTitleEffectSchema } from "../session/fields/effect-schema.js";
import {
  sessionPlacementShowRequestEffectSchema,
  sessionPlacementShowResultEffectSchema,
} from "../session/placement/effect-schema.js";
import {
  sessionSearchRequestEffectSchema,
  sessionSearchResultEffectSchema,
} from "../session/search/effect-schema.js";
import {
  shipRequestEffectSchema,
  shipResultEffectSchema,
} from "../session/ship/effect-schema.js";
import {
  sessionReadMarkRequestEffectSchema,
  sessionReadMarkResultEffectSchema,
  sessionSnoozeClearRequestEffectSchema,
  sessionSnoozeClearResultEffectSchema,
  sessionSnoozeSetRequestEffectSchema,
  sessionSnoozeSetResultEffectSchema,
} from "../session/triage/effect-schema.js";
import {
  sessionUnarchiveRequestEffectSchema,
  sessionUnarchiveResultEffectSchema,
} from "../session/unarchive/effect-schema.js";
import {
  sessionCommandRequestEffectSchema,
  sessionCommandResultEffectSchema,
} from "../session-command/effect-schema.js";
import {
  projectGuardRequestEffectSchema,
  projectGuardResultEffectSchema,
} from "../session-guard/effect-schema.js";
import {
  sessionToolsRequestPayloadEffectSchema,
  sessionToolsShowResultEffectSchema,
} from "../session-tool/effect-schema.js";
import {
  skillsSyncRequestEffectSchema,
  skillsSyncResultEffectSchema,
} from "../skills-sync/effect-schema.js";
import {
  sourceControlRequestEffectSchema,
  sourceControlResultEffectSchema,
} from "../source-control/effect-schema.js";
import {
  teamWorkspaceRequestEffectSchema,
  teamWorkspaceResultEffectSchema,
} from "../team-workspace/effect-schema.js";
import {
  terminalRequestPayloadEffectSchema,
  terminalSuccessResultEffectSchema,
} from "../terminal/effect-schema.js";
import {
  projectToolRulesShowResultEffectSchema,
  toolRulesRequestEffectSchema,
} from "../tool-rules/effect-schema.js";
import {
  triggerRequestEffectSchema,
  triggerResultEffectSchema,
} from "../trigger/effect-schema.js";
import {
  turnRequestPayloadEffectSchema,
  turnSuccessResultEffectSchema,
} from "../turn/effect-schema.js";
import {
  voiceRequestPayloadEffectSchema,
  voiceSuccessResultEffectSchema,
} from "../voice/effect-schema.js";
import {
  webhooksRequestEffectSchema,
  webhooksResultEffectSchema,
} from "../webhooks/effect-schema.js";

import {
  LOCAL_NODE_TOKEN_LENGTH,
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  MAX_NODE_API_OBSERVATION_SCOPES,
  MAX_NODE_API_OBSERVED_AGGREGATES,
  MAX_NODE_API_SIGNED_CURSOR_LENGTH,
  NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
} from "./node-api/index.js";
import { RECEIPT_LIST_FILTER_METHODS } from "./receipt-list.js";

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

/** `receipt.list` filters on the methods that record their own receipt. */
export const receiptListParametersEffectSchema =
  makeReceiptListParametersEffectSchema(
    Schema.Literals(RECEIPT_LIST_FILTER_METHODS),
  );

export const localNodeRequestPayloadEffectSchema = Schema.Union([
  presentationRequestEffectSchema,
  executionRequestPayloadEffectSchema,
  executionRelocationRequestPayloadEffectSchema,
  executionWorktreeRequestPayloadEffectSchema,
  integrationAuthorizationRequestPayloadEffectSchema,
  interactionRequestEffectSchema,
  approvalRequestEffectSchema,
  invocationContextRequestPayloadEffectSchema,
  installedHarnessRequestPayloadEffectSchema,
  harnessInstallRequestEffectSchema,
  Schema.Struct({
    method: Schema.Literal("node.status"),
    parameters: Schema.Struct({
      hostHealth: Schema.optional(Schema.Literals([true, "pressure"])),
    }),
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
  portLeaseRequestEffectSchema,
  eventsRequestEffectSchema,
  pairingRequestEffectSchema,
  principalRequestEffectSchema,
  githubRequestEffectSchema,
  boardRequestEffectSchema,
  boardPlanRequestEffectSchema,
  boardManageRequestEffectSchema,
  boardThreadRequestEffectSchema,
  browserRequestEffectSchema,
  editorRequestEffectSchema,
  triggerRequestEffectSchema,
  goalRequestEffectSchema,
  sessionCommandRequestEffectSchema,
  nodeUpdateRequestEffectSchema,
  nodeSnapshotRequestEffectSchema,
  reachRequestEffectSchema,
  referenceRequestEffectSchema,
  migrationRequestEffectSchema,
  remoteNodeRequestEffectSchema,
  routineRequestEffectSchema,
  runLedgerRequestEffectSchema,
  projectGuardRequestEffectSchema,
  projectWorkspaceRequestPayloadEffectSchema,
  projectPageRequestEffectSchema,
  providerRequestPayloadEffectSchema,
  runtimeRequestPayloadEffectSchema,
  secretOperationRequestEffectSchema,
  sessionToolsRequestPayloadEffectSchema,
  sessionRequestPayloadEffectSchema,
  sessionPlacementShowRequestEffectSchema,
  sessionSearchRequestEffectSchema,
  sessionDefaultsShowRequestEffectSchema,
  sessionUnarchiveRequestEffectSchema,
  sessionCheckpointRequestEffectSchema,
  sessionBackgroundRequestEffectSchema,
  sessionReadMarkRequestEffectSchema,
  sessionSnoozeSetRequestEffectSchema,
  sessionSnoozeClearRequestEffectSchema,
  agentPermissionRequestEffectSchema,
  sessionSpawnCapsRequestEffectSchema,
  sessionSpawnRecordRequestEffectSchema,
  connectionRequestEffectSchema,
  containerRequestEffectSchema,
  holdRequestEffectSchema,
  inboxRequestEffectSchema,
  agentsRequestEffectSchema,
  webhooksRequestEffectSchema,
  mcpServersRequestEffectSchema,
  projectLinksRequestEffectSchema,
  discoveryRequestEffectSchema,
  skillsSyncRequestEffectSchema,
  shipRequestEffectSchema,
  prMergeRequestEffectSchema,
  sourceControlRequestEffectSchema,
  toolRulesRequestEffectSchema,
  teamWorkspaceRequestEffectSchema,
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
  Schema.isBetweenLength(LOCAL_NODE_TOKEN_LENGTH, LOCAL_NODE_TOKEN_LENGTH),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/u),
);

export const localNodeInvocationAuthenticationEffectSchema = Schema.Struct({
  credential: Schema.String.check(
    Schema.isBetweenLength(43, 43),
    Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u),
  ),
  scheme: Schema.Literal("maia.invocation-attachment/v1"),
});

const localNodeTimestampEffectSchema = Schema.String.check(
  Schema.isBetweenLength(20, 64),
);

const localNodeInstanceEffectSchema = Schema.Struct({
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
  /** The kernel bounds every process tree (Linux cgroup v2, Windows Job Object). */
  Schema.Struct({
    hardLimitEnforcement: Schema.Literal("enforced"),
    metricSampling: Schema.Literal("host_sampled"),
    mode: Schema.Literal("hard_containment"),
    observedPressureTermination: Schema.Literal("disabled"),
    releaseQualified: Schema.Literal(false),
    sourceCandidate: Schema.Literal(true),
  }),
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
    "run_node_in_delegated_cgroup",
    "upgrade_kernel",
    "verify_native_host",
  ]),
  observations: processResourceObservationsEffectSchema,
  pressure: Schema.Literals([
    "admission_degraded",
    "cgroup_delegation_unavailable",
    "cleanup_unknown",
    "healthy",
    "landlock_scoped_unavailable",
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

/**
 * Without a delegated cgroup or the Landlock scopes the Linux helper refuses
 * every launch, so the projection claims no containment and admits nothing.
 */
const launchBlockerIsConsistent = (
  value: typeof localNodeProcessResourcesStructEffectSchema.Type,
): boolean =>
  (value.pressure === "cgroup_delegation_unavailable") ===
    (value.nextStep === "run_node_in_delegated_cgroup") &&
  (value.pressure === "landlock_scoped_unavailable") ===
    (value.nextStep === "upgrade_kernel") &&
  ((value.pressure !== "cgroup_delegation_unavailable" &&
    value.pressure !== "landlock_scoped_unavailable") ||
    (value.capability.mode === "unavailable" &&
      value.admission.state === "unavailable"));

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
    launchBlockerIsConsistent(value) &&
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

/**
 * What a Linux Node's host gives the vendor executors' own sandboxes, read
 * without running anything: bubblewrap and socat on the Node's PATH, and
 * whether bubblewrap may create user namespaces (`no_nesting`: one, but a
 * nested one gets no capabilities). Other platforms send none.
 */
const localNodeExecutorHostEffectSchema = Schema.Struct({
  bubblewrap: Schema.Literals(["found", "missing"]),
  /**
   * The coding agent CLI sandbox's `/proc` race mitigation on this host:
   * `gateway_only` when the host allows it, which a gateway Connection with
   * its own base URL and an approved CLI version then gets; `withheld` with
   * the reason, a WSL kernel or an administrator setting, when the host
   * withholds it from every Connection.
   */
  procEnvironMitigation: Schema.optional(
    Schema.Union([
      Schema.Struct({ state: Schema.Literal("gateway_only") }),
      Schema.Struct({
        reason: Schema.String.check(Schema.isBetweenLength(1, 512)),
        state: Schema.Literal("withheld"),
      }),
    ]),
  ),
  /**
   * Where the Node's worker read denials (its runtime folder and the provider
   * auth file) lie: `inside_tmp` when one lies inside `/tmp`, which Codex's
   * sandbox hides before it mounts the denial; `unreadable` when a link in
   * their paths does not resolve. Either refuses sandboxed Codex Sessions
   * until the owner moves them. A Node that reads none sends none.
   */
  readDenials: Schema.optional(
    Schema.Literals(["inside_tmp", "outside_tmp", "unreadable"]),
  ),
  socat: Schema.Literals(["found", "missing"]),
  userNamespaces: Schema.Literals(["allowed", "no_nesting", "restricted"]),
});

const hostPercentEffectSchema = Schema.Number.check(
  Schema.isBetween({ maximum: 100, minimum: 0 }),
);

/**
 * What the Node's host read when it answered (D-228 fleet view): CPU load per
 * core, the percent of memory available and of the state disk free, and when
 * the Node read them. A host that cannot read one of them sends no `host`,
 * never a zero.
 */
const localNodeHostEffectSchema = Schema.Struct({
  diskFreePercent: hostPercentEffectSchema,
  loadPerCpu: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  memoryAvailablePercent: hostPercentEffectSchema,
  observedAt: localNodeTimestampEffectSchema,
});

const hostAmount = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const hostPressureResource = Schema.Literals(["cpu", "memory", "disk"]);

/**
 * A live Session behind CPU or memory pressure: its resident memory and its
 * CPU between two reads (100 is one core); an unmeasured value is absent.
 */
const hostPressureContributorEffectSchema = Schema.Struct({
  containment: Schema.optional(Schema.Literal("none")),
  cpuPercent: Schema.optional(hostAmount),
  projectId: protocolIdentifierEffectSchema,
  rssBytes: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  sampleWindowMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ maximum: 30_000, minimum: 1000 })),
  ),
  sessionId: protocolIdentifierEffectSchema,
  title: Schema.optional(sessionTitleEffectSchema),
});

/** Omitted measurements and verdicts mean the Node lacks the readings for them. */
const localNodeHostHealthEffectSchema = Schema.Struct({
  /** Under CPU or memory pressure, to a caller that may list and observe Sessions: the five that use the most. */
  contributors: Schema.optional(
    Schema.Array(hostPressureContributorEffectSchema).check(
      Schema.isBetweenLength(1, 5),
    ),
  ),
  cpuCores: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
  cpuUsedPercent: Schema.optional(hostPercentEffectSchema),
  diskFreeGib: Schema.optional(hostAmount),
  diskFreePercent: Schema.optional(hostPercentEffectSchema),
  diskPressure: Schema.optional(Schema.Literals(["ok", "warn", "overloaded"])),
  diskTotalGib: Schema.optional(hostAmount),
  loadPerCpu: Schema.optional(hostAmount),
  memoryAvailableGib: Schema.optional(hostAmount),
  memoryAvailablePercent: Schema.optional(hostPercentEffectSchema),
  memoryTotalGib: Schema.optional(hostAmount),
  observedAt: localNodeTimestampEffectSchema,
  pressure: Schema.optional(
    Schema.Union([
      Schema.Struct({
        level: Schema.Literal("ok"),
        resources: Schema.Tuple([]),
      }),
      Schema.Struct({
        level: Schema.Literals(["busy", "warn", "overloaded"]),
        resources: Schema.NonEmptyArray(hostPressureResource),
      }),
    ]),
  ),
});

/** Event journal retention: absent when the storage is unavailable, so it never reports invented zeros. */
const localNodeEventRetentionEffectSchema = Schema.Struct({
  /** Present once an end-of-run checkpoint ran: true when a reader still held the log. */
  checkpointBlocked: Schema.optional(Schema.Boolean),
  /** Logical bytes above the size limit; zero when within it. */
  excessBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** Milliseconds since the lowest retained row's time; absent for an empty journal. */
  oldestAgeMs: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
});

export const localNodeStatusResultEffectSchema = Schema.Struct({
  ...localNodeInstanceEffectSchema.fields,
  admissionCaps: Schema.optional(
    Schema.Struct({
      defaultAccountSessions: Schema.Int.check(
        Schema.isBetween({ maximum: 64, minimum: 1 }),
      ),
      maximumActiveSessions: Schema.Int.check(
        Schema.isBetween({ maximum: 64, minimum: 1 }),
      ),
    }),
  ),
  /**
   * The source checkout a development Node runs from, as `pnpm dev:node` or
   * `pnpm dev:self` named it at start: the full commit and, on a branch, its
   * name. A build that embeds a release commit sends none.
   */
  checkout: Schema.optional(
    Schema.Struct({
      branch: Schema.optional(
        Schema.String.check(Schema.isPattern(/^[\w./+-]{1,255}$/u)),
      ),
      commit: Schema.String.check(
        Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u),
      ),
    }),
  ),
  /** The full source commit a release build embeds; other builds send none. */
  commit: Schema.optional(
    Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u)),
  ),
  executorHost: Schema.optional(localNodeExecutorHostEffectSchema),
  /** Whether approval grants take effect: `off` is the Node's kill switch (D-199). */
  headlessApprovals: Schema.optional(Schema.Literals(["off", "on"])),
  host: Schema.optional(localNodeHostEffectSchema),
  /** Whether the Node's owner allows host-authority Sessions (D-198); a Node without the mode sends none. */
  hostAuthority: Schema.optional(Schema.Literals(["disabled", "enabled"])),
  hostHealth: Schema.optional(localNodeHostHealthEffectSchema),
  /**
   * The name the Node's host goes by, as its operating system reports it, so
   * a client names the machine a Session runs on. A host that reports none
   * sends none.
   */
  hostName: Schema.optional(
    Schema.String.check(Schema.isPattern(/^\P{Cc}{1,253}$/u)),
  ),
  method: Schema.Literal("node.status"),
  processResources: localNodeProcessResourcesEffectSchema,
  storage: Schema.Struct({
    events: Schema.optional(localNodeEventRetentionEffectSchema),
    integrity: Schema.Literals(["ok", "unavailable"]),
    journalMode: Schema.Literal("wal"),
    schemaTag: Schema.String.check(
      Schema.isBetweenLength(20, 64),
      Schema.isPattern(/^maia\.node-storage\/v[1-9]\d*$/u),
    ),
    schemaVersion: Schema.Int.check(
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(65_535),
    ),
  }),
  /** The Node's release version; a Node that predates the field sends none. */
  version: Schema.optional(Schema.String.check(Schema.isBetweenLength(1, 64))),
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

/** Named members keep the declaration of this wide union small. */
type LocalNodeSuccessResultMembers = readonly [
  typeof presentationResultEffectSchema,
  typeof executionSuccessResultEffectSchema,
  typeof executionRelocationSuccessResultEffectSchema,
  typeof executionWorktreeSuccessResultEffectSchema,
  typeof integrationAuthorizationSuccessResultEffectSchema,
  typeof interactionResultEffectSchema,
  typeof approvalResultEffectSchema,
  typeof invocationContextSuccessResultEffectSchema,
  typeof installedHarnessListResultEffectSchema,
  typeof harnessInstallResultEffectSchema,
  typeof localNodeStatusResultEffectSchema,
  typeof localNodeShutdownResultEffectSchema,
  typeof monitorBootstrapCreateResultEffectSchema,
  typeof receiptGetResultEffectSchema,
  typeof receiptListResultEffectSchema,
  typeof orchestrationSuccessResultEffectSchema,
  typeof portLeaseResultEffectSchema,
  typeof eventsReadResultEffectSchema,
  typeof pairingResultEffectSchema,
  typeof principalResultEffectSchema,
  typeof githubResultEffectSchema,
  typeof boardResultEffectSchema,
  typeof boardTaskPlanResultEffectSchema,
  typeof boardManageResultEffectSchema,
  typeof boardThreadResultEffectSchema,
  typeof browserResultEffectSchema,
  typeof editorResultEffectSchema,
  typeof triggerResultEffectSchema,
  typeof goalResultEffectSchema,
  typeof sessionCommandResultEffectSchema,
  typeof nodeUpdateResultEffectSchema,
  typeof nodeSnapshotResultEffectSchema,
  typeof reachResultEffectSchema,
  typeof referenceResultEffectSchema,
  typeof migrationResultEffectSchema,
  typeof remoteNodeResultEffectSchema,
  typeof routineResultEffectSchema,
  typeof runLedgerResultEffectSchema,
  typeof projectGuardResultEffectSchema,
  typeof projectWorkspaceSuccessResultEffectSchema,
  typeof projectPageResultEffectSchema,
  typeof providerPoolListResultEffectSchema,
  typeof runtimeProbeResultEffectSchema,
  typeof secretOperationResultEffectSchema,
  typeof sessionToolsShowResultEffectSchema,
  typeof sessionSuccessResultEffectSchema,
  typeof sessionPlacementShowResultEffectSchema,
  typeof sessionSearchResultEffectSchema,
  typeof sessionDefaultsShowResultEffectSchema,
  typeof sessionUnarchiveResultEffectSchema,
  typeof sessionCheckpointResultEffectSchema,
  typeof sessionBackgroundResultEffectSchema,
  typeof sessionReadMarkResultEffectSchema,
  typeof sessionSnoozeSetResultEffectSchema,
  typeof sessionSnoozeClearResultEffectSchema,
  typeof agentPermissionResultEffectSchema,
  typeof sessionSpawnCapsResultEffectSchema,
  typeof sessionSpawnRecordResultEffectSchema,
  typeof connectionResultEffectSchema,
  typeof containerResultEffectSchema,
  typeof holdResultEffectSchema,
  typeof inboxResultEffectSchema,
  typeof agentsResultEffectSchema,
  typeof webhooksResultEffectSchema,
  typeof mcpServersResultEffectSchema,
  typeof projectLinksResultEffectSchema,
  typeof discoveryResultEffectSchema,
  typeof skillsSyncResultEffectSchema,
  typeof shipResultEffectSchema,
  typeof prMergeResultEffectSchema,
  typeof sourceControlResultEffectSchema,
  typeof projectToolRulesShowResultEffectSchema,
  typeof teamWorkspaceResultEffectSchema,
  typeof terminalSuccessResultEffectSchema,
  typeof turnSuccessResultEffectSchema,
  typeof voiceSuccessResultEffectSchema,
];

export const localNodeSuccessResultEffectSchema: Schema.Union<LocalNodeSuccessResultMembers> =
  Schema.Union([
    presentationResultEffectSchema,
    executionSuccessResultEffectSchema,
    executionRelocationSuccessResultEffectSchema,
    executionWorktreeSuccessResultEffectSchema,
    integrationAuthorizationSuccessResultEffectSchema,
    interactionResultEffectSchema,
    approvalResultEffectSchema,
    invocationContextSuccessResultEffectSchema,
    installedHarnessListResultEffectSchema,
    harnessInstallResultEffectSchema,
    localNodeStatusResultEffectSchema,
    localNodeShutdownResultEffectSchema,
    monitorBootstrapCreateResultEffectSchema,
    receiptGetResultEffectSchema,
    receiptListResultEffectSchema,
    orchestrationSuccessResultEffectSchema,
    portLeaseResultEffectSchema,
    eventsReadResultEffectSchema,
    pairingResultEffectSchema,
    principalResultEffectSchema,
    githubResultEffectSchema,
    boardResultEffectSchema,
    boardTaskPlanResultEffectSchema,
    boardManageResultEffectSchema,
    boardThreadResultEffectSchema,
    browserResultEffectSchema,
    editorResultEffectSchema,
    triggerResultEffectSchema,
    goalResultEffectSchema,
    sessionCommandResultEffectSchema,
    nodeUpdateResultEffectSchema,
    nodeSnapshotResultEffectSchema,
    reachResultEffectSchema,
    referenceResultEffectSchema,
    migrationResultEffectSchema,
    remoteNodeResultEffectSchema,
    routineResultEffectSchema,
    runLedgerResultEffectSchema,
    projectGuardResultEffectSchema,
    projectWorkspaceSuccessResultEffectSchema,
    projectPageResultEffectSchema,
    providerPoolListResultEffectSchema,
    runtimeProbeResultEffectSchema,
    secretOperationResultEffectSchema,
    sessionToolsShowResultEffectSchema,
    sessionSuccessResultEffectSchema,
    sessionPlacementShowResultEffectSchema,
    sessionSearchResultEffectSchema,
    sessionDefaultsShowResultEffectSchema,
    sessionUnarchiveResultEffectSchema,
    sessionCheckpointResultEffectSchema,
    sessionBackgroundResultEffectSchema,
    sessionReadMarkResultEffectSchema,
    sessionSnoozeSetResultEffectSchema,
    sessionSnoozeClearResultEffectSchema,
    agentPermissionResultEffectSchema,
    sessionSpawnCapsResultEffectSchema,
    sessionSpawnRecordResultEffectSchema,
    connectionResultEffectSchema,
    containerResultEffectSchema,
    holdResultEffectSchema,
    inboxResultEffectSchema,
    agentsResultEffectSchema,
    webhooksResultEffectSchema,
    mcpServersResultEffectSchema,
    projectLinksResultEffectSchema,
    discoveryResultEffectSchema,
    skillsSyncResultEffectSchema,
    shipResultEffectSchema,
    prMergeResultEffectSchema,
    sourceControlResultEffectSchema,
    projectToolRulesShowResultEffectSchema,
    teamWorkspaceResultEffectSchema,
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

const emptyObjectEffectSchema = Schema.Record(Schema.String, Schema.Never);
const timestampEffectSchema = Schema.String.check(
  Schema.isBetweenLength(20, 64),
);
const sha256DigestEffectSchema = Schema.String.check(
  Schema.isBetweenLength(71, 71),
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
);
const signedCursorEffectSchema = Schema.String.check(
  Schema.isBetweenLength(48, MAX_NODE_API_SIGNED_CURSOR_LENGTH),
  Schema.isPattern(/^scur_[A-Za-z0-9_-]+$/u),
);
const loopbackOriginEffectSchema = Schema.String.check(
  Schema.isBetweenLength(18, 32),
  Schema.isPattern(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u),
  Schema.makeFilter(
    (origin) => {
      const port = Number(origin.slice(origin.lastIndexOf(":") + 1));
      return Number.isSafeInteger(port) && port >= 1 && port <= 65_535;
    },
    { expected: "an exact IPv4-loopback HTTP origin with a valid port" },
  ),
);

export const nodeApiAuthenticationEffectSchema = Schema.Struct({
  scheme: Schema.Literal("maia.node.bearer/v1"),
  token: localNodeTokenEffectSchema,
});

const REACH_ORIGIN = /^http:\/\/((?:\d{1,3}\.){3}\d{1,3}):([1-9]\d{0,4})$/u;

// D-230: an origin on a private IPv4 address and a port from 1024, the bind
// range the Node's reach listener accepts. A client connects to one; the Node
// never writes it to a file.
const reachOriginEffectSchema = Schema.String.check(
  Schema.isBetweenLength(20, 28),
  Schema.isPattern(REACH_ORIGIN),
  Schema.makeFilter(
    (origin) => {
      const [, address = "", port = ""] = REACH_ORIGIN.exec(origin) ?? [];
      return isReachBind({ address, port: Number(port) });
    },
    {
      expected:
        "an HTTP origin on a private IPv4 address with a port from 1024 to 65535",
    },
  ),
);

const HTTPS_ORIGIN =
  /^https:\/\/((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?)(?::([1-9][0-9]{0,4}))?$/u;

// A TLS front of a Node on a private DNS name: a canonical lowercase name of
// two labels or more whose last label starts with a letter, which refuses an
// IP literal, and an explicit port other than 443. ASCII digits alone, so the
// iOS shell's ICU copy of the pattern admits the same origins.
const httpsOriginEffectSchema = Schema.String.check(
  Schema.isBetweenLength(11, 268),
  Schema.isPattern(HTTPS_ORIGIN),
  Schema.makeFilter(
    (origin) => {
      const [, host = "", port] = HTTPS_ORIGIN.exec(origin) ?? [];
      return (
        host.length <= 253 &&
        (port === undefined || (Number(port) <= 65_535 && port !== "443"))
      );
    },
    { expected: "a canonical HTTPS origin on a DNS name" },
  ),
);

const nodeApiEndpointFields = {
  observationPath: Schema.Literal(NODE_API_OBSERVATION_PATH),
  operationPath: Schema.Literal(NODE_API_OPERATION_PATH),
  transport: Schema.Literal("http-websocket"),
};

/** The endpoint a Node writes to its ready record and descriptor: loopback alone. */
export const nodeApiLoopbackEndpointEffectSchema = Schema.Struct({
  ...nodeApiEndpointFields,
  origin: loopbackOriginEffectSchema,
});

/** The endpoint a client connects to: the Node's loopback origin, a private-network reach origin or an HTTPS front. */
export const nodeApiEndpointEffectSchema = Schema.Struct({
  ...nodeApiEndpointFields,
  origin: Schema.Union([
    loopbackOriginEffectSchema,
    reachOriginEffectSchema,
    httpsOriginEffectSchema,
  ]),
});

export const nodeApiReadyRecordEffectSchema = Schema.Struct({
  ...localNodeInstanceEffectSchema.fields,
  endpoint: nodeApiLoopbackEndpointEffectSchema,
  kind: Schema.Literal("maia.node-api.ready"),
  lifecycle: Schema.Literal("ready"),
  protocolVersion: protocolVersionEffectSchema,
  schemaVersion: Schema.Literal(NODE_API_SCHEMA_VERSION),
});

export const nodeApiConnectionDescriptorEffectSchema = Schema.Struct({
  ...localNodeInstanceEffectSchema.fields,
  credentialPath: Schema.String.check(Schema.isBetweenLength(1, 4096)),
  descriptorVersion: Schema.Literal(NODE_API_CONNECTION_DESCRIPTOR_VERSION),
  endpoint: nodeApiLoopbackEndpointEffectSchema,
  kind: Schema.Literal("maia.node-api.connection"),
  lifecycle: Schema.Literal("ready"),
  lifecycleOwner: Schema.Literal("desktop"),
  protocolVersion: protocolVersionEffectSchema,
  schemaVersion: Schema.Literal(NODE_API_SCHEMA_VERSION),
});

export const nodeApiObservationScopeEffectSchema = Schema.Union([
  Schema.Struct({
    instanceId: protocolIdentifierEffectSchema,
    kind: Schema.Literal("node"),
  }),
  Schema.Struct({
    aggregateId: protocolIdentifierEffectSchema,
    aggregateType: protocolIdentifierEffectSchema,
    kind: Schema.Literal("aggregate"),
  }),
]);

const observationScopesEffectSchema = Schema.Array(
  nodeApiObservationScopeEffectSchema,
).check(
  Schema.isBetweenLength(1, MAX_NODE_API_OBSERVATION_SCOPES),
  Schema.makeFilter(
    (scopes) =>
      new Set(scopes.map((scope) => JSON.stringify(scope))).size ===
      scopes.length,
    { expected: "unique exact observation scopes" },
  ),
);

export const nodeApiObservationSubscribeEffectSchema = Schema.Struct({
  authentication: nodeApiAuthenticationEffectSchema,
  kind: Schema.Literal("subscribe"),
  messageId: protocolIdentifierEffectSchema,
  operationId: Schema.Literal("observe.events"),
  parameters: Schema.Struct({
    afterCursor: Schema.optional(signedCursorEffectSchema),
    maxBatchRecords: Schema.Int.check(
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(MAX_NODE_API_OBSERVATION_BATCH_RECORDS),
    ),
    scopes: observationScopesEffectSchema,
  }),
  protocolVersion: protocolVersionEffectSchema,
  schemaVersion: Schema.Literal(NODE_API_SCHEMA_VERSION),
});

export const nodeApiObservedAggregateEffectSchema = Schema.Struct({
  aggregateId: protocolIdentifierEffectSchema,
  aggregateType: protocolIdentifierEffectSchema,
  revision: aggregateRevisionEffectSchema,
});

export const nodeApiObservationRecordEffectSchema = Schema.Struct({
  aggregateId: protocolIdentifierEffectSchema,
  aggregateRevision: aggregateRevisionEffectSchema,
  aggregateType: protocolIdentifierEffectSchema,
  eventCursor: aggregateRevisionEffectSchema,
  eventType: protocolIdentifierEffectSchema,
  recordedAt: timestampEffectSchema,
  schemaVersion: Schema.Literal("maia.node-observation/v1"),
});

export const nodeApiObservationCheckpointEffectSchema = Schema.Struct({
  coverage: Schema.Literals(["complete", "filtered"]),
  cursor: signedCursorEffectSchema,
  eventCursor: aggregateRevisionEffectSchema,
  instanceId: protocolIdentifierEffectSchema,
  policyRevision: aggregateRevisionEffectSchema,
  principalId: protocolIdentifierEffectSchema,
  scopeDigest: sha256DigestEffectSchema,
});

const streamFrameFields = {
  correlationId: protocolIdentifierEffectSchema,
  operationId: Schema.Literal("observe.events"),
  protocolVersion: protocolVersionEffectSchema,
  schemaVersion: Schema.Literal(NODE_API_SCHEMA_VERSION),
  sequence: aggregateRevisionEffectSchema,
  streamId: protocolIdentifierEffectSchema,
};

const snapshotFrameEffectSchema = Schema.Struct({
  ...streamFrameFields,
  checkpoint: nodeApiObservationCheckpointEffectSchema,
  data: Schema.Struct({
    aggregates: Schema.Array(nodeApiObservedAggregateEffectSchema).check(
      Schema.isMaxLength(MAX_NODE_API_OBSERVED_AGGREGATES),
    ),
  }),
  kind: Schema.Literal("snapshot"),
  sequence: Schema.Literal("0"),
  terminal: Schema.Literal(false),
});

const eventFrameEffectSchema = Schema.Struct({
  ...streamFrameFields,
  checkpoint: nodeApiObservationCheckpointEffectSchema,
  data: Schema.Struct({
    records: Schema.Array(nodeApiObservationRecordEffectSchema).check(
      Schema.isBetweenLength(1, MAX_NODE_API_OBSERVATION_BATCH_RECORDS),
    ),
  }),
  kind: Schema.Literal("event"),
  terminal: Schema.Literal(false),
});

const heartbeatFrameEffectSchema = Schema.Struct({
  ...streamFrameFields,
  checkpoint: nodeApiObservationCheckpointEffectSchema,
  data: emptyObjectEffectSchema,
  kind: Schema.Literal("heartbeat"),
  terminal: Schema.Literal(false),
});

const gapFrameEffectSchema = Schema.Struct({
  ...streamFrameFields,
  checkpoint: nodeApiObservationCheckpointEffectSchema,
  data: Schema.Struct({
    headEventCursor: aggregateRevisionEffectSchema,
    oldestAvailableEventCursor: aggregateRevisionEffectSchema,
    reason: Schema.Literals(["backpressure", "cursor_expired"]),
    recovery: Schema.Literal("resubscribe-without-cursor"),
  }),
  kind: Schema.Literal("gap"),
  terminal: Schema.Literal(true),
});

const resetFrameEffectSchema = Schema.Struct({
  ...streamFrameFields,
  data: Schema.Struct({
    current: Schema.Struct({
      instanceId: protocolIdentifierEffectSchema,
      policyRevision: aggregateRevisionEffectSchema,
      principalId: protocolIdentifierEffectSchema,
      scopeDigest: sha256DigestEffectSchema,
    }),
    reason: Schema.Literals([
      "cursor_invalid",
      "epoch_changed",
      "policy_changed",
      "policy_revoked",
      "principal_changed",
      "scope_changed",
    ]),
    recovery: Schema.Literal("reauthenticate-and-resnapshot"),
  }),
  kind: Schema.Literal("reset"),
  terminal: Schema.Literal(true),
});

const errorFrameEffectSchema = Schema.Struct({
  ...streamFrameFields,
  data: Schema.Struct({ error: protocolErrorEffectSchema }),
  kind: Schema.Literal("error"),
  terminal: Schema.Literal(true),
});

const summaryFrameEffectSchema = Schema.Struct({
  ...streamFrameFields,
  checkpoint: nodeApiObservationCheckpointEffectSchema,
  data: Schema.Struct({
    reason: Schema.Literals(["client_closed", "completed", "server_shutdown"]),
  }),
  kind: Schema.Literal("summary"),
  terminal: Schema.Literal(true),
});

export const nodeApiObservationFrameEffectSchema = Schema.Union([
  snapshotFrameEffectSchema,
  eventFrameEffectSchema,
  heartbeatFrameEffectSchema,
  gapFrameEffectSchema,
  resetFrameEffectSchema,
  errorFrameEffectSchema,
  summaryFrameEffectSchema,
]);
