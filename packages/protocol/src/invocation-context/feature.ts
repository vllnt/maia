import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** The authenticated client's own context: who is calling, with what role and allowed actions. */
export const INVOCATION_CONTEXT_FEATURE_OPERATIONS = [
  {
    method: "context.show",
    nodeHandler: "invocationContext",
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
        reason: "Agent definitions may not request client context reads yet.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      session: {
        description:
          "Show this Session's identity, Workspace and allowed operations. Never returns its credential.",
        group: "core",
        readOnly: true,
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "showCurrentContext" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const INVOCATION_CONTEXT_FEATURE: MaiaOperationsFeature<
  "invocation-context",
  typeof INVOCATION_CONTEXT_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "invocation-context",
  operations: INVOCATION_CONTEXT_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/invocation-context/v1",
});
