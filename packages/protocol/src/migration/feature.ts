import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * The checks an import's creates would meet, run without a write: the same
 * validators each class's create runs, so `maia migrate plan` forecasts each
 * refusal the Node gives at `maia migrate apply`.
 */
export const MIGRATION_FEATURE_OPERATIONS = [
  {
    method: "migration.plan.check",
    nodeHandler: "migration",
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
        reason: "A person runs a migration and reviews its plan.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      operatorOnly: true,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const MIGRATION_FEATURE: MaiaOperationsFeature<
  "migration",
  typeof MIGRATION_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "migration",
  operations: MIGRATION_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/migration/v1",
});
