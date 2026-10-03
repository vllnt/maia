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
      cli: "maia [--json] [--profile <name>] interaction list <project-id> <session-id> [--status <pending|answered|cancelled|expired>] [--limit <1..100>] [--after <cursor>]",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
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
      cli: "maia [--json] [--profile <name>] interaction show <interaction-id>",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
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
      cli: "maia [--json] [--profile <name>] interaction respond --input-stdin",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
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
      cli: "maia [--json] [--profile <name>] interaction cancel --input-stdin",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "cancelInteraction" },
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
