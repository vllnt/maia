import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** Human answers to recorded agent questions. */
export const INTERACTION_FEATURE_OPERATIONS = [
  {
    method: "interaction.list",
    nodeHandler: "interaction",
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
        access: "human-only",
        reason: "Interactions are a person's to read.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listInteractions" },
  },
  {
    method: "interaction.show",
    nodeHandler: "interaction",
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
        access: "human-only",
        reason: "Interactions are a person's to read.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showInteraction" },
  },
  {
    method: "interaction.respond",
    nodeHandler: "interaction",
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
    primitives: ["confirmation", "message", "receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason: "Only a person answers an interaction.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "respondToInteraction" },
  },
  {
    method: "interaction.cancel",
    nodeHandler: "interaction",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason: "Only a person cancels an interaction.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "cancelInteraction" },
  },
  {
    method: "interaction.create",
    nodeHandler: "interaction",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["message", "receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason: "Only a person opens an interaction for another person.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "createInteraction" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const INTERACTION_FEATURE: MaiaOperationsFeature<
  "interaction",
  typeof INTERACTION_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "interaction",
  operations: INTERACTION_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/interaction/v1",
});
