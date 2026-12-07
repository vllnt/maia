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
      agent: { access: "eligible" },
      cli: true,
      coordinator: {
        description:
          "Report local Node readiness and storage and process health. Set hostHealth to true to include CPU, RAM and disk pressure.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      session: {
        group: "runtime",
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "status" },
  },
  {
    method: "monitor.bootstrap.create",
    nodeHandler: "monitor",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "reversible",
    },
    primitives: ["read"],
    projections: {
      agent: {
        access: "unsupported",
        reason:
          "A monitor bootstrap link is for a person's browser, not an Agent definition.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "createMonitorBootstrap" },
  },
  {
    method: "node.shutdown",
    nodeHandler: "nodeStatus",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "native-idempotent",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "consequential",
    },
    primitives: ["confirmation"],
    projections: {
      agent: {
        access: "human-only",
        reason: "Only the operator or Desktop stops the Node.",
      },
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "shutdown" },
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
