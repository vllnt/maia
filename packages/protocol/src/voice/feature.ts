import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
} from "../feature/descriptor/index.js";

import {
  VOICE_ORCHESTRATOR_REVIEWED_SKILL,
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT_SCHEMA,
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT_SHA256,
} from "./orchestrator-system-prompt.js";
import {
  VOICE_ORCHESTRATOR_OPERATION_BINDINGS,
  VOICE_ORCHESTRATOR_TOOL_NAME,
} from "./policy/index.js";

export const VOICE_FEATURE_SCHEMA_VERSION = "maia.feature/voice/v1";

export const VOICE_FEATURE_OPERATIONS = [
  {
    method: "voice.orchestrator.context.show",
    nodeHandler: "voice",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read", "rule", "skill"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request voice reads yet.",
      },
      cli: false,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: {
      client: "voice-orchestrator",
      operation: "showVoiceOrchestratorContext",
    },
  },
  {
    method: "voice.orchestrator.tool.call",
    nodeHandler: "voice",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "scope-and-tool-call-id",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["read", "preview"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request voice changes yet.",
      },
      cli: false,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: {
        bindings: VOICE_ORCHESTRATOR_OPERATION_BINDINGS,
        tool: VOICE_ORCHESTRATOR_TOOL_NAME,
      },
    },
    sdk: {
      client: "voice-orchestrator",
      operation: "callVoiceOrchestratorTool",
    },
  },
  {
    method: "voice.pi.relay.preview",
    nodeHandler: "voice",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "command-id",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["message", "preview"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request voice changes yet.",
      },
      cli: false,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: {
      client: "local-node",
      operation: "previewVoiceToPi",
    },
  },
  {
    method: "voice.pi.relay",
    nodeHandler: "voice",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "external-uncertain",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "message", "receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason: "Only a person confirms a voice relay to Pi.",
      },
      cli: false,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: {
      client: "local-node",
      operation: "relayVoiceToPi",
    },
  },
  {
    method: "voice.pi.relay.reconcile",
    nodeHandler: "voice",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "reconciles",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read", "receipt"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request voice reads yet.",
      },
      cli: false,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: {
      client: "local-node",
      operation: "reconcileVoiceToPi",
    },
  },
  {
    method: "voice.managed-turn.preview",
    nodeHandler: "voice",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "scope-and-tool-call-id",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["message", "preview"],
    projections: {
      agent: { access: "eligible" },
      cli: false,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewVoiceManagedTurn" },
  },
  {
    method: "voice.managed-turn.confirm",
    nodeHandler: "voice",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "external-uncertain",
      idempotency: "scope-and-tool-call-id",
      ownReceipt: false,
      receipt: "required",
      receiptMethod: "turn.send",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "message", "receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason: "Only a person confirms a managed voice turn.",
      },
      cli: false,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmVoiceManagedTurn" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const VOICE_FEATURE = defineMaiaFeature({
  contributions: {
    routines: [],
    rules: [
      {
        id: "voice-orchestrator-system-prompt",
        schemaVersion: VOICE_ORCHESTRATOR_SYSTEM_PROMPT_SCHEMA,
        sha256: VOICE_ORCHESTRATOR_SYSTEM_PROMPT_SHA256,
        source: "packages/protocol/src/voice/orchestrator-system-prompt.ts",
      },
    ],
    schedules: [],
    skills: [VOICE_ORCHESTRATOR_REVIEWED_SKILL],
  },
  id: "voice",
  operations: VOICE_FEATURE_OPERATIONS,
  schemaVersion: VOICE_FEATURE_SCHEMA_VERSION,
});
