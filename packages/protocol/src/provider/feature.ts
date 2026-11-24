import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** The Maia provider pools. */
export const PROVIDER_FEATURE_OPERATIONS = [
  {
    method: "provider.pool.list",
    nodeHandler: "provider",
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
        reason: "Agent definitions may not request provider pool reads yet.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listProviderPools" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const PROVIDER_FEATURE: MaiaOperationsFeature<
  "provider",
  typeof PROVIDER_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "provider",
  operations: PROVIDER_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/provider/v1",
});
