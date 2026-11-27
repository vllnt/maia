import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** Versioned Agent definitions of a Project; a person changes them in two phases. */
export const AGENTS_FEATURE_OPERATIONS = [
  {
    method: "agents.detect",
    nodeHandler: "agents",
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
    primitives: ["read"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request agent catalog reads yet.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "detectAgents" },
  },
  {
    method: "agents.list",
    nodeHandler: "agents",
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
    primitives: ["read"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request agent catalog reads yet.",
      },
      cli: true,
      coordinator: {
        description:
          "List a Project's Agent definitions: harness, Connection, model, effort, instruction and revision. Disabled Agents stay listed as evidence.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listAgents" },
  },
  {
    method: "agents.show",
    nodeHandler: "agents",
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
    primitives: ["read"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request agent catalog reads yet.",
      },
      cli: true,
      coordinator: {
        description:
          "Show one Agent definition at its current or a named revision, with the digest of its content.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showAgent" },
  },
  {
    method: "agents.change.preview",
    nodeHandler: "agents",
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
    primitives: ["preview"],
    projections: {
      agent: {
        access: "human-only",
        reason:
          "A person reviews this agent catalog change before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewAgentChange" },
  },
  {
    method: "agents.change.confirm",
    nodeHandler: "agents",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason: "Only a person confirms agent catalog changes.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmAgentChange" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const AGENTS_FEATURE: MaiaOperationsFeature<
  "agents",
  typeof AGENTS_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "agents",
  operations: AGENTS_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/agents/v1",
});
