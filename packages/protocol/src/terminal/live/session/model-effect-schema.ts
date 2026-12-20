import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../../envelope/effect-schema.js";

import {
  MAX_TERMINAL_COLUMNS,
  MAX_TERMINAL_FAILURE_MESSAGE_LENGTH,
  MAX_TERMINAL_GENERATION,
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  MAX_TERMINAL_ROWS,
  MIN_TERMINAL_COLUMNS,
  MIN_TERMINAL_ROWS,
  TERMINAL_REVOCATION_POLICY_REVISION,
} from "./policy.js";
import {
  LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
  LIVE_TERMINAL_SCHEMA_VERSION,
} from "./version.js";

export const boundedInt = (minimum: number, maximum: number) =>
  Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(minimum),
    Schema.isLessThanOrEqualTo(maximum),
  );

export const viewportFields = {
  columns: boundedInt(MIN_TERMINAL_COLUMNS, MAX_TERMINAL_COLUMNS),
  rows: boundedInt(MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS),
};
export const nativeSequenceFields = {
  nativeOperationSequence: boundedInt(
    1,
    MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE,
  ),
};

export const liveTerminalViewportEffectSchema = Schema.Struct(viewportFields);

export const liveTerminalExecutionCapabilityEffectSchema = Schema.Struct({
  assumption: Schema.Literal(
    "cooperative_unsandboxed_local_user_code_may_include_automation",
  ),
  hardContainment: Schema.Literal(false),
  limits: Schema.Struct({
    cpuTime: Schema.Literal("unavailable"),
    memory: Schema.Literal("unavailable"),
    processCount: Schema.Literal("unavailable"),
    survivorCleanup: Schema.Literal("unavailable"),
    wallTime: Schema.Literal("cooperative"),
  }),
  measurementSources: Schema.Struct({
    host: Schema.Literal("process_host"),
    knownMembers: Schema.Literals([
      "darwin_descendant_snapshot",
      "linux_cgroup",
    ]),
  }),
  releaseQualified: Schema.Literal(false),
  revocationPolicyRevision: Schema.Literal(TERMINAL_REVOCATION_POLICY_REVISION),
  sourceCandidate: Schema.Literal(true),
  tier: Schema.Literal("local_user_interactive_terminal"),
});

const pendingCleanupEffectSchema = Schema.Struct({
  semantic: Schema.Literal("known_identity_members"),
  state: Schema.Literal("pending"),
});

const completeCleanupEffectSchema = Schema.Struct({
  semantic: Schema.Literal("known_identity_members_complete"),
  state: Schema.Literal("known_identity_members_complete"),
  unknownSurvivorExclusion: Schema.Literal("unavailable"),
});

const terminalFailureEffectSchema = Schema.Struct({
  message: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_TERMINAL_FAILURE_MESSAGE_LENGTH),
  ),
  step: Schema.Literals(["cleanup", "launch", "prepare", "protocol", "run"]),
});

const unknownCleanupEffectSchema = Schema.Struct({
  failure: Schema.optional(terminalFailureEffectSchema),
  reason: Schema.Literals([
    "cleanup_deadline",
    "containment_lost",
    "host_failed",
    "identity_observation_lost",
    "native_acknowledgement_lost",
    "node_restarted",
  ]),
  semantic: Schema.Literal("known_identity_members"),
  state: Schema.Literal("unknown"),
});

export const liveTerminalCleanupEffectSchema = Schema.Union([
  pendingCleanupEffectSchema,
  completeCleanupEffectSchema,
  unknownCleanupEffectSchema,
]);

export const terminalExitEffectSchema = Schema.Struct({
  code: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(255),
    ),
  ),
  observedAt: recordedAtEffectSchema,
  signal: Schema.optional(
    Schema.Literals(["hangup", "interrupt", "kill", "terminate", "unknown"]),
  ),
});

const sessionBaseFields = {
  capability: liveTerminalExecutionCapabilityEffectSchema,
  chunkHead: aggregateRevisionEffectSchema,
  createdAt: recordedAtEffectSchema,
  eventHead: aggregateRevisionEffectSchema,
  generation: boundedInt(1, MAX_TERMINAL_GENERATION),
  id: protocolIdentifierEffectSchema,
  mutationHead: aggregateRevisionEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  revision: aggregateRevisionEffectSchema,
  schemaVersion: Schema.Literal(LIVE_TERMINAL_SCHEMA_VERSION),
  updatedAt: recordedAtEffectSchema,
  viewport: liveTerminalViewportEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: aggregateRevisionEffectSchema,
};

const activeSessionEffectSchema = (state: "creating" | "running") =>
  Schema.Struct({
    ...sessionBaseFields,
    cleanup: pendingCleanupEffectSchema,
    state: Schema.Literal(state),
  });

const closingSessionEffectSchema = Schema.Struct({
  ...sessionBaseFields,
  cleanup: pendingCleanupEffectSchema,
  state: Schema.Literal("closing"),
});

const restartingSessionEffectSchema = Schema.Struct({
  ...sessionBaseFields,
  cleanup: Schema.Union([
    pendingCleanupEffectSchema,
    completeCleanupEffectSchema,
  ]),
  state: Schema.Literal("restarting"),
});

const exitedSessionEffectSchema = Schema.Struct({
  ...sessionBaseFields,
  cleanup: liveTerminalCleanupEffectSchema,
  exit: terminalExitEffectSchema,
  state: Schema.Literal("exited"),
});

const disconnectedSessionEffectSchema = Schema.Struct({
  ...sessionBaseFields,
  cleanup: unknownCleanupEffectSchema,
  exit: Schema.optional(terminalExitEffectSchema),
  state: Schema.Literal("disconnected"),
});

export const liveTerminalSessionEffectSchema = Schema.Union([
  activeSessionEffectSchema("creating"),
  activeSessionEffectSchema("running"),
  closingSessionEffectSchema,
  restartingSessionEffectSchema,
  exitedSessionEffectSchema,
  disconnectedSessionEffectSchema,
]);

export const decodedBase64Bytes = (value: string): number => {
  let padding = 0;
  if (value.endsWith("==")) padding = 2;
  else if (value.endsWith("=")) padding = 1;
  return (value.length / 4) * 3 - padding;
};

export const encodedJsonBytes = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;

const base64Bytes = (maximumBytes: number, expected: string) =>
  Schema.String.check(
    Schema.makeFilter(
      (value) => {
        if (
          value.length === 0 ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
            value,
          )
        ) {
          return false;
        }
        return decodedBase64Bytes(value) <= maximumBytes;
      },
      { expected },
    ),
  );

export const outputBytesEffectSchema = base64Bytes(
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  "base64 terminal output encoded from at most 32768 bytes",
);
export const inputBytesEffectSchema = base64Bytes(
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  "base64 terminal input encoded from at most 32768 bytes",
);

export const liveTerminalOutputChunkEffectSchema = Schema.Struct({
  bytesBase64: outputBytesEffectSchema,
  capability: liveTerminalExecutionCapabilityEffectSchema,
  cursor: aggregateRevisionEffectSchema,
  generation: boundedInt(1, MAX_TERMINAL_GENERATION),
  recordedAt: recordedAtEffectSchema,
  schemaVersion: Schema.Literal(LIVE_TERMINAL_EVENT_SCHEMA_VERSION),
  terminalId: protocolIdentifierEffectSchema,
});
