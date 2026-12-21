import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../../envelope/effect-schema.js";
import {
  boundedInt,
  decodedBase64Bytes,
  encodedJsonBytes,
  liveTerminalCleanupEffectSchema,
  liveTerminalExecutionCapabilityEffectSchema,
  liveTerminalOutputChunkEffectSchema,
  liveTerminalSessionEffectSchema,
  outputBytesEffectSchema,
  terminalExitEffectSchema,
} from "../session/effect-schema.js";
import {
  LIVE_TERMINAL_CREATE_FAILURE_CLEANUP_POLICY,
  LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
  LIVE_TERMINAL_RESTART_POLICY,
  LIVE_TERMINAL_STATE_CHANGED_EDGES,
  MAX_TERMINAL_GENERATION,
  MAX_TERMINAL_SCROLLBACK_BYTES,
  MAX_TERMINAL_SCROLLBACK_LINES,
  MAX_TERMINAL_SNAPSHOT_CHUNKS,
  MAX_TERMINAL_SNAPSHOT_RESPONSE_BYTES,
} from "../session/index.js";

const observerEventFields = {
  capability: liveTerminalExecutionCapabilityEffectSchema,
  cursor: aggregateRevisionEffectSchema,
  recordedAt: recordedAtEffectSchema,
  schemaVersion: Schema.Literal(LIVE_TERMINAL_EVENT_SCHEMA_VERSION),
  terminalGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  terminalId: protocolIdentifierEffectSchema,
};

const terminalStateChangedEdges = new Set<string>([
  ...LIVE_TERMINAL_STATE_CHANGED_EDGES.map(([from, to]) => `${from}:${to}`),
  ...LIVE_TERMINAL_RESTART_POLICY.stateChanged.map(
    ({ from, to }) => `${from}:${to}`,
  ),
]);

const restartStateChangedIsAdmitted = (value: {
  readonly previousCleanup: { readonly state: string };
  readonly previousState: string;
  readonly terminal: {
    readonly cleanup: { readonly state: string };
    readonly state: string;
  };
}): boolean =>
  LIVE_TERMINAL_RESTART_POLICY.stateChanged.some(
    (policy) =>
      value.previousState === policy.from &&
      value.terminal.state === policy.to &&
      value.previousCleanup.state === policy.previousCleanup &&
      value.terminal.cleanup.state === policy.resultingCleanup,
  );

type LifecycleTransitionFacts = {
  readonly capability: { readonly revocationPolicyRevision: string };
  readonly cursor: string;
  readonly previousCleanup: { readonly state: string };
  readonly previousGeneration: number;
  readonly previousRevision: string;
  readonly previousState: string;
  readonly terminal: {
    readonly capability: { readonly revocationPolicyRevision: string };
    readonly cleanup: { readonly reason?: string; readonly state: string };
    readonly eventHead: string;
    readonly generation: number;
    readonly id: string;
    readonly revision: string;
    readonly state: string;
  };
  readonly terminalGeneration: number;
  readonly terminalId: string;
  readonly transition: string;
};

const generationTransitionMatches = (
  value: LifecycleTransitionFacts,
  policy: {
    readonly from: string;
    readonly previousCleanup: string;
    readonly resultingCleanup: string;
    readonly to: string;
  },
): boolean =>
  value.previousState === policy.from &&
  value.terminal.state === policy.to &&
  value.previousCleanup.state === policy.previousCleanup &&
  value.terminal.cleanup.state === policy.resultingCleanup &&
  value.previousGeneration < MAX_TERMINAL_GENERATION &&
  value.terminalGeneration === value.previousGeneration + 1;

const lifecycleIdentityMatches = (value: LifecycleTransitionFacts): boolean =>
  value.terminal.id === value.terminalId &&
  value.terminal.generation === value.terminalGeneration &&
  value.terminal.capability.revocationPolicyRevision ===
    value.capability.revocationPolicyRevision &&
  value.terminal.eventHead === value.cursor &&
  BigInt(value.terminal.revision) === BigInt(value.previousRevision) + 1n;

const createFailureCleanupMatches = (
  value: LifecycleTransitionFacts,
): boolean =>
  value.transition === "create-failure-cleanup" &&
  value.previousState === LIVE_TERMINAL_CREATE_FAILURE_CLEANUP_POLICY.from &&
  value.terminal.state === LIVE_TERMINAL_CREATE_FAILURE_CLEANUP_POLICY.to &&
  value.terminalGeneration === value.previousGeneration &&
  value.previousCleanup.state ===
    LIVE_TERMINAL_CREATE_FAILURE_CLEANUP_POLICY.previousCleanup &&
  value.terminal.cleanup.state ===
    LIVE_TERMINAL_CREATE_FAILURE_CLEANUP_POLICY.resultingCleanup;

const stateChangeMatches = (value: LifecycleTransitionFacts): boolean =>
  value.transition === "state-changed" &&
  value.terminalGeneration === value.previousGeneration &&
  terminalStateChangedEdges.has(
    `${value.previousState}:${value.terminal.state}`,
  ) &&
  (value.terminal.state !== "restarting" ||
    restartStateChangedIsAdmitted(value));

const lifecycleTransitionIsAdmitted = (
  value: LifecycleTransitionFacts,
): boolean => {
  if (!lifecycleIdentityMatches(value)) return false;
  if (value.transition === "generation-started") {
    return generationTransitionMatches(
      value,
      LIVE_TERMINAL_RESTART_POLICY.generationStarted,
    );
  }
  if (value.transition === "generation-outcome-unknown") {
    return (
      generationTransitionMatches(
        value,
        LIVE_TERMINAL_RESTART_POLICY.generationOutcomeUnknown,
      ) && value.terminal.cleanup.reason === "native_acknowledgement_lost"
    );
  }
  return createFailureCleanupMatches(value) || stateChangeMatches(value);
};

const liveTerminalLifecycleTransitionEventEffectSchema = Schema.Struct({
  ...observerEventFields,
  previousCleanup: liveTerminalCleanupEffectSchema,
  previousGeneration: boundedInt(1, MAX_TERMINAL_GENERATION),
  previousRevision: aggregateRevisionEffectSchema,
  previousState: Schema.Literals([
    "closing",
    "creating",
    "disconnected",
    "exited",
    "restarting",
    "running",
  ]),
  terminal: liveTerminalSessionEffectSchema,
  transition: Schema.Literals([
    "create-failure-cleanup",
    "generation-outcome-unknown",
    "generation-started",
    "state-changed",
  ]),
  type: Schema.Literal("lifecycle-transition"),
}).check(
  Schema.makeFilter(lifecycleTransitionIsAdmitted, {
    expected:
      "a lifecycle transition matching its terminal, generation, and prior cleanup",
  }),
);

export const liveTerminalObserverEventEffectSchema = Schema.Union([
  Schema.Struct({
    ...observerEventFields,
    bytesBase64: outputBytesEffectSchema,
    type: Schema.Literal("output"),
  }),
  Schema.Struct({
    ...observerEventFields,
    exit: terminalExitEffectSchema,
    type: Schema.Literal("exit"),
  }),
  Schema.Struct({
    ...observerEventFields,
    cleanup: liveTerminalCleanupEffectSchema,
    type: Schema.Literal("cleanup"),
  }),
  Schema.Struct({
    ...observerEventFields,
    leaseId: protocolIdentifierEffectSchema,
    reason: Schema.Literals(["expired", "policy", "released", "superseded"]),
    type: Schema.Literal("controller-revoked"),
  }),
  Schema.Struct({
    ...observerEventFields,
    headCursor: aggregateRevisionEffectSchema,
    oldestAvailableCursor: aggregateRevisionEffectSchema,
    reason: Schema.Literals(["backpressure", "cursor_expired"]),
    recovery: Schema.Literal("resync-required"),
    requestedAfterCursor: Schema.optional(aggregateRevisionEffectSchema),
    type: Schema.Literal("gap"),
  }),
  liveTerminalLifecycleTransitionEventEffectSchema,
]);

export const liveTerminalObserverSnapshotEffectSchema = Schema.Struct({
  headCursor: aggregateRevisionEffectSchema,
  oldestAvailableCursor: aggregateRevisionEffectSchema,
  retainedBytes: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(MAX_TERMINAL_SCROLLBACK_BYTES),
  ),
  retainedLines: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(MAX_TERMINAL_SCROLLBACK_LINES),
  ),
  tail: Schema.Array(liveTerminalOutputChunkEffectSchema).check(
    Schema.isMaxLength(MAX_TERMINAL_SNAPSHOT_CHUNKS),
  ),
  terminal: liveTerminalSessionEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.tail.every((chunk) => chunk.terminalId === value.terminal.id) &&
      value.tail.reduce(
        (total, chunk) => total + decodedBase64Bytes(chunk.bytesBase64),
        0,
      ) <= MAX_TERMINAL_SNAPSHOT_RESPONSE_BYTES &&
      encodedJsonBytes(value) <= MAX_TERMINAL_SNAPSHOT_RESPONSE_BYTES,
    { expected: "a terminal observer snapshot within its response byte cap" },
  ),
);
