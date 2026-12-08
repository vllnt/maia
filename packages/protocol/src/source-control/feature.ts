import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * The source-control providers the Node reads through the person's own CLI
 * (D-348, D-461), provider-neutral: GitHub through `gh` today. Reads of the
 * CLI's install and sign-in status and of the repositories it reaches; the
 * Node never reads a token.
 */
export const SOURCE_CONTROL_FEATURE_OPERATIONS = [
  {
    method: "source-control.status",
    nodeHandler: "sourceControl",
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
        reason:
          "Agent definitions may not request source-control status reads yet.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
  {
    method: "source-control.repositories.list",
    nodeHandler: "sourceControl",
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
        reason:
          "Agent definitions may not list source-control repositories yet.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const SOURCE_CONTROL_FEATURE: MaiaOperationsFeature<
  "source-control",
  typeof SOURCE_CONTROL_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "source-control",
  operations: SOURCE_CONTROL_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/source-control/v1",
});
