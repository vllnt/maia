import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * The remote Nodes this Node registered. Clients list them to address each
 * one over the SSH stdio bridge; installing and removing remain CLI commands.
 */
export const REMOTE_NODE_FEATURE_OPERATIONS = [
  {
    method: "node.remote.list",
    nodeHandler: "remoteNode",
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
      cli: "maia [--json] [--profile <name>] node list [--all]",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listRemoteNodes" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const REMOTE_NODE_FEATURE: MaiaOperationsFeature<
  "remote-node",
  typeof REMOTE_NODE_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "remote-node",
  operations: REMOTE_NODE_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/remote-node/v1",
});
