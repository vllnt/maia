import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** The probe of one harness runtime. */
export const RUNTIME_FEATURE_OPERATIONS = [
  {
    method: "runtime.probe",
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
        reason: "Agent definitions may not request runtime reads yet.",
      },
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "probeRuntime" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const RUNTIME_FEATURE: MaiaOperationsFeature<
  "runtime",
  typeof RUNTIME_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "runtime",
  operations: RUNTIME_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/runtime/v1",
});
