import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../descriptor/index.js";

/** Executor Connection reads, including account usage limits. */
export const CONNECTION_FEATURE_OPERATIONS = [
  {
    method: "connection.list",
    nodeHandler: "connection",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      agent: false,
      cli: "maia [--json] [--profile <name>] connection list [--limit <1..100>] [--after <cursor>]",
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listConnections" },
  },
  {
    method: "connection.usage.show",
    nodeHandler: "connection",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      agent: false,
      cli: "maia [--json] [--profile <name>] connection usage <connection-id> [--refresh]",
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showConnectionUsage" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const CONNECTION_FEATURE: MaiaOperationsFeature<
  "connection",
  typeof CONNECTION_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "connection",
  operations: CONNECTION_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/connection/v1",
});
