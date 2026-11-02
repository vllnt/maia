import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
} from "../envelope/effect-schema.js";

import {
  voiceManagedTurnPreviewResultEffectSchema,
  voiceManagedTurnRequestPayloadEffectSchema,
} from "./managed-turn-effect-schema.js";
import {
  MAX_VOICE_ORCHESTRATOR_CONTEXT_BYTES,
  MAX_VOICE_ORCHESTRATOR_SAFE_MESSAGE_BYTES,
  MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES,
  MAX_VOICE_ORCHESTRATOR_TOOL_REQUEST_BYTES,
  VOICE_ORCHESTRATOR_TOOL_DESCRIPTION,
  VOICE_ORCHESTRATOR_TOOL_NAME,
} from "./policy.js";
import {
  voicePiRelayPreviewResultEffectSchema,
  voicePiRelayRequestPayloadEffectSchema,
  voicePiRelaySuccessResultEffectSchema,
} from "./relay-effect-schema.js";
import {
  VOICE_ORCHESTRATOR_CONTEXT_SCHEMA_VERSION,
  VOICE_ORCHESTRATOR_TOOL_CALL_RESULT_SCHEMA_VERSION,
  VOICE_ORCHESTRATOR_TOOL_RESULT_SCHEMA_VERSION,
} from "./version.js";

const utf8 = new TextEncoder();
type ExactEmptyParameters = Readonly<Record<string, never>>;
const isExactEmptyParameters = (
  value: unknown,
): value is ExactEmptyParameters =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === 0;
const encodedWithin = (value: unknown, maximumBytes: number): boolean => {
  try {
    const encoded = JSON.stringify(value);
    return (
      encoded !== undefined && utf8.encode(encoded).byteLength <= maximumBytes
    );
  } catch {
    return false;
  }
};
const persistedRevisionEffectSchema = aggregateRevisionEffectSchema.check(
  Schema.isPattern(/^[1-9]\d*$/u),
);
const sha256EffectSchema = Schema.String.check(
  Schema.isBetweenLength(71, 71),
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
);
const relayBodyEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 4096),
  Schema.isPattern(/^[^\0]*$/u),
  Schema.makeFilter(
    (value) => value.trim().length > 0 && utf8.encode(value).byteLength <= 4096,
    { expected: "non-empty, non-NUL text encoded within 4096 UTF-8 bytes" },
  ),
);

export const voiceOrchestratorToolParametersEffectSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("ask"),
    utterance: relayBodyEffectSchema,
  }),
  Schema.Struct({ action: Schema.Literal("status") }),
]);

export const voiceOrchestratorToolCallEffectSchema = Schema.Struct({
  args: voiceOrchestratorToolParametersEffectSchema,
  toolCallId: protocolIdentifierEffectSchema,
  toolName: Schema.Literal(VOICE_ORCHESTRATOR_TOOL_NAME),
});

const voiceOrchestratorParametersDocument = JsonSchema.toDocumentDraft07(
  // Realtime function declarations reject top-level unions. This is the
  // generation shape; Node still validates the strict action union above.
  Schema.toJsonSchemaDocument(
    Schema.Struct({
      action: Schema.Literals(["ask", "status"]),
      utterance: Schema.optionalKey(relayBodyEffectSchema),
    }),
    { onExcessProperty: "error" },
  ),
);

export const voiceOrchestratorToolParametersJsonSchemaEffect: Readonly<
  Record<string, unknown>
> = {
  ...voiceOrchestratorParametersDocument.schema,
  ...(Object.keys(voiceOrchestratorParametersDocument.definitions).length === 0
    ? {}
    : { definitions: voiceOrchestratorParametersDocument.definitions }),
};

// Native JSON transports may reorder object keys. Compare against the fixed
// generated tree, retaining exact keys, array order, and primitive values.
const matchesToolSchema = (actual: unknown, expected: unknown): boolean => {
  if (actual === expected) return true;
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((value, index) => matchesToolSchema(actual[index], value))
    );
  }
  if (expected === null || typeof expected !== "object") return false;
  if (actual === null || typeof actual !== "object" || Array.isArray(actual))
    return false;
  const keys = Object.keys(expected);
  return (
    Object.keys(actual).length === keys.length &&
    keys.every(
      (key) =>
        Object.hasOwn(actual, key) &&
        matchesToolSchema(Reflect.get(actual, key), Reflect.get(expected, key)),
    )
  );
};

export const voiceOrchestratorToolDefinitionEffectSchema = Schema.Struct({
  description: Schema.Literal(VOICE_ORCHESTRATOR_TOOL_DESCRIPTION),
  name: Schema.Literal(VOICE_ORCHESTRATOR_TOOL_NAME),
  parameters: Schema.Record(Schema.String, Schema.Unknown).check(
    Schema.makeFilter(
      (value) =>
        matchesToolSchema(
          value,
          voiceOrchestratorToolParametersJsonSchemaEffect,
        ),
      { expected: "the canonical Maia voice tool parameter schema" },
    ),
  ),
  type: Schema.Literal("function"),
});

const voiceOrchestratorToolResultFields = {
  releaseQualified: Schema.Literal(false),
  schemaVersion: Schema.Literal(VOICE_ORCHESTRATOR_TOOL_RESULT_SCHEMA_VERSION),
};

const voiceOrchestratorSafeMessageEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_VOICE_ORCHESTRATOR_SAFE_MESSAGE_BYTES),
  Schema.makeFilter(
    (value) =>
      utf8.encode(value).byteLength <=
      MAX_VOICE_ORCHESTRATOR_SAFE_MESSAGE_BYTES,
    { expected: "a safe message encoded within 256 UTF-8 bytes" },
  ),
);

export const voiceOrchestratorToolResultEffectSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("status"),
    authority: Schema.Literal("managed-maia-agent"),
    data: Schema.Union([
      Schema.Struct({
        status: Schema.Literals(["no-managed-turn", "unknown"]),
      }),
      Schema.Struct({
        result: Schema.Struct({
          phase: Schema.Literals([
            "queued",
            "dispatching",
            "running",
            "completed",
            "failed",
            "interrupted",
            "outcome-unknown",
          ]),
          reason: Schema.optional(voiceOrchestratorSafeMessageEffectSchema),
          text: Schema.optional(
            Schema.String.check(
              Schema.makeFilter(
                (value) => utf8.encode(value).byteLength <= 2048,
                { expected: "agent output within 2048 UTF-8 bytes" },
              ),
            ),
          ),
          truncated: Schema.Boolean,
        }),
        sessionId: protocolIdentifierEffectSchema,
        status: Schema.Literal("ok"),
        turnId: protocolIdentifierEffectSchema,
      }),
    ]),
    error: Schema.Null,
    interaction: Schema.Null,
    receipt: Schema.Null,
    releaseQualified: Schema.Literal(false),
    schemaVersion: Schema.Literal("maia.voice-managed-status-result/v1"),
    status: Schema.Literal("managed-status"),
  }).check(
    Schema.makeFilter(
      (value) => encodedWithin(value, MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES),
      { expected: "managed status within the voice tool output byte bound" },
    ),
  ),
  Schema.Struct({
    action: Schema.Literal("ask"),
    authority: Schema.Literal("managed-maia-agent"),
    error: Schema.Null,
    interaction: Schema.Struct({
      applyMethod: Schema.Literal("voice.managed-turn.confirm"),
      commandId: protocolIdentifierEffectSchema,
      expectedSessionRevision: persistedRevisionEffectSchema,
      expiresAt: Schema.String.check(
        Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u),
      ),
      requiresTrustedGesture: Schema.Literal(true),
      sessionId: protocolIdentifierEffectSchema,
    }),
    receipt: Schema.Null,
    releaseQualified: Schema.Literal(false),
    schemaVersion: Schema.Literal("maia.voice-managed-preview-result/v1"),
    status: Schema.Literal("awaiting-confirmation"),
  }),
  Schema.Struct({
    ...voiceOrchestratorToolResultFields,
    action: Schema.Literal("ask"),
    error: Schema.Null,
    interaction: Schema.Struct({
      applyMethod: Schema.Literal("voice.pi.relay"),
      kind: Schema.Literal("confirmation-required"),
      previewId: protocolIdentifierEffectSchema,
      requiresTrustedGesture: Schema.Literal(true),
    }),
    receipt: Schema.Null,
    status: Schema.Literal("confirmation-required"),
  }),
  Schema.Struct({
    ...voiceOrchestratorToolResultFields,
    action: Schema.Literal("status"),
    data: Schema.Struct({
      lifecycle: Schema.Literals([
        "starting",
        "ready",
        "draining",
        "stopped",
        "failed",
      ]),
      method: Schema.Literal("node.status"),
      processResources: Schema.Struct({
        activeTrees: Schema.Int.check(
          Schema.isGreaterThanOrEqualTo(0),
          Schema.isLessThanOrEqualTo(128),
        ),
        admissionState: Schema.Literals([
          "available",
          "degraded",
          "pressured",
          "saturated",
          "unavailable",
        ]),
        cleanupUnknownTrees: Schema.Int.check(
          Schema.isGreaterThanOrEqualTo(0),
          Schema.isLessThanOrEqualTo(128),
        ),
        nextStep: Schema.Literals([
          "close_idle_terminal",
          "inspect_cleanup_unknown",
          "inspect_observed_pressure",
          "none",
          "run_node_in_delegated_cgroup",
          "upgrade_kernel",
          "verify_native_host",
        ]),
        pressure: Schema.Literals([
          "admission_degraded",
          "cgroup_delegation_unavailable",
          "cleanup_unknown",
          "healthy",
          "landlock_scoped_unavailable",
          "observed_pressure",
          "warning",
        ]),
      }),
      storageIntegrity: Schema.Literals(["ok", "unavailable"]),
    }),
    error: Schema.Null,
    interaction: Schema.Null,
    receipt: Schema.Null,
    status: Schema.Literal("ok"),
  }),
  Schema.Struct({
    ...voiceOrchestratorToolResultFields,
    action: Schema.Literals(["ask", "status", "unknown"]),
    error: Schema.Struct({
      code: Schema.Literals([
        "bridge_unavailable",
        "call_conflict",
        "capacity_exceeded",
        "invalid_input",
        "scope_stale",
      ]),
      message: voiceOrchestratorSafeMessageEffectSchema,
    }),
    interaction: Schema.Null,
    receipt: Schema.Null,
    status: Schema.Literal("rejected"),
  }),
]);

export const voiceOrchestratorContextShowParametersEffectSchema =
  Schema.declare<ExactEmptyParameters>(isExactEmptyParameters, {
    description: "an exact empty object",
  });

export const voiceOrchestratorToolCallParametersEffectSchema = Schema.Struct({
  call: Schema.Unknown,
  scopeId: protocolIdentifierEffectSchema,
}).check(
  Schema.makeFilter(
    (value) => encodedWithin(value, MAX_VOICE_ORCHESTRATOR_TOOL_REQUEST_BYTES),
    { expected: "a bounded Maia voice tool request" },
  ),
);

const voiceOrchestratorScopeEffectSchema = Schema.Struct({
  contextRevision: persistedRevisionEffectSchema,
  id: protocolIdentifierEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: persistedRevisionEffectSchema,
});

export const voiceOrchestratorContextShowResultEffectSchema = Schema.Struct({
  method: Schema.Literal("voice.orchestrator.context.show"),
  releaseQualified: Schema.Literal(false),
  schemaVersion: Schema.Literal(VOICE_ORCHESTRATOR_CONTEXT_SCHEMA_VERSION),
  scope: voiceOrchestratorScopeEffectSchema,
  systemPrompt: Schema.String.check(
    Schema.isBetweenLength(1, MAX_VOICE_ORCHESTRATOR_CONTEXT_BYTES),
  ),
  systemPromptSha256: sha256EffectSchema,
  systemPromptVersion: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(65_535),
  ),
  tools: Schema.Tuple([voiceOrchestratorToolDefinitionEffectSchema]),
}).check(
  Schema.makeFilter(
    (value) => encodedWithin(value, MAX_VOICE_ORCHESTRATOR_CONTEXT_BYTES),
    { expected: "a bounded Maia voice orchestrator context" },
  ),
);

const voiceOrchestratorClientInteractionEffectSchema = Schema.Union([
  Schema.Null,
  Schema.Struct({
    body: relayBodyEffectSchema,
    confirmation: voicePiRelayPreviewResultEffectSchema,
    kind: Schema.Literal("confirmation-required"),
  }),
]);

const voiceOrchestratorToolCallResultStructEffectSchema = Schema.Struct({
  interaction: voiceOrchestratorClientInteractionEffectSchema,
  method: Schema.Literal("voice.orchestrator.tool.call"),
  modelResult: voiceOrchestratorToolResultEffectSchema,
  releaseQualified: Schema.Literal(false),
  schemaVersion: Schema.Literal(
    VOICE_ORCHESTRATOR_TOOL_CALL_RESULT_SCHEMA_VERSION,
  ),
  scopeId: protocolIdentifierEffectSchema,
});

type VoiceOrchestratorToolCallResultValue =
  typeof voiceOrchestratorToolCallResultStructEffectSchema.Type;

const voiceOrchestratorToolCallResultIsConsistent = (
  value: VoiceOrchestratorToolCallResultValue,
): boolean => {
  if (value.modelResult.status !== "confirmation-required")
    return value.interaction === null;
  return (
    value.interaction !== null &&
    value.interaction.kind === "confirmation-required" &&
    value.interaction.confirmation.commandId ===
      value.modelResult.interaction.previewId &&
    value.interaction.confirmation.workspaceId.length > 0
  );
};

export const voiceOrchestratorToolCallResultEffectSchema =
  voiceOrchestratorToolCallResultStructEffectSchema.check(
    Schema.makeFilter(voiceOrchestratorToolCallResultIsConsistent, {
      expected:
        "a proof-free model result matching its exact client confirmation",
    }),
    Schema.makeFilter(
      (value) =>
        encodedWithin(
          value.modelResult,
          MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES,
        ),
      { expected: "a bounded Maia voice model result" },
    ),
  );

const voiceOrchestratorRequestPayloadEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("voice.orchestrator.context.show"),
    parameters: voiceOrchestratorContextShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("voice.orchestrator.tool.call"),
    parameters: voiceOrchestratorToolCallParametersEffectSchema,
  }),
]);

export const voiceRequestPayloadEffectSchema = Schema.Union([
  voiceManagedTurnRequestPayloadEffectSchema,
  voiceOrchestratorRequestPayloadEffectSchema,
  voicePiRelayRequestPayloadEffectSchema,
]);

export const voiceSuccessResultEffectSchema = Schema.Union([
  voiceManagedTurnPreviewResultEffectSchema,
  voiceOrchestratorContextShowResultEffectSchema,
  voiceOrchestratorToolCallResultEffectSchema,
  voicePiRelaySuccessResultEffectSchema,
]);
