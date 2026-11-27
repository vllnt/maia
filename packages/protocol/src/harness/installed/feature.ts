import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../../feature/descriptor/index.js";

/** The agent harnesses installed on this machine. */
export const HARNESS_INSTALLED_FEATURE_OPERATIONS = [
  {
    method: "harness.installed.list",
    nodeHandler: "harness",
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
        reason: "Agent definitions may not request harness reads yet.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listInstalledHarnesses" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const HARNESS_INSTALLED_FEATURE: MaiaOperationsFeature<
  "harness-installed",
  typeof HARNESS_INSTALLED_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "harness-installed",
  operations: HARNESS_INSTALLED_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/harness-installed/v1",
});
