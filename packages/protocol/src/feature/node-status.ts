import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "./descriptor/index.js";

/**
 * The Node's own readiness, which the Node API answers before dispatch. It
 * lives in the feature scope because local-node, which owns the status
 * schema, composes the registry, so the registry cannot import local-node.
 */
export const NODE_STATUS_FEATURE_OPERATIONS = [
  {
    method: "node.status",
    nodeHandler: "nodeStatus",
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
      cli: "maia [--json] [--profile <name>] status",
      coordinator: {
        description:
          "Report whether the local Maia Node is ready, with its storage and process health.",
        destructive: false,
        readOnly: true,
      },
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "status" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const NODE_STATUS_FEATURE: MaiaOperationsFeature<
  "node-status",
  typeof NODE_STATUS_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "node-status",
  operations: NODE_STATUS_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/node-status/v1",
});
