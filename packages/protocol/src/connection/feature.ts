import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** Executor Connection reads, account usage limits and system setup. */
export const CONNECTION_FEATURE_OPERATIONS = [
  {
    method: "connection.detect",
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
      cli: "maia [--json] [--profile <name>] connection detect",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "detectConnections" },
  },
  {
    method: "connection.system.preview",
    nodeHandler: "connection",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "command-id",
      receipt: "none",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["preview"],
    projections: {
      cli: "maia [--json] [--profile <name>] setup [--max-sessions <1..16>] [--yes] [--command-id <id>]",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewSystemConnections" },
  },
  {
    method: "connection.system.confirm",
    nodeHandler: "connection",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "receipt"],
    projections: {
      cli: "maia [--json] [--profile <name>] setup [--max-sessions <1..16>] [--yes] [--command-id <id>]",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmSystemConnections" },
  },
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
      cli: "maia [--json] [--profile <name>] connection list [--limit <1..100>] [--after <cursor>]",
      coordinator: false,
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
      cli: "maia [--json] [--profile <name>] connection usage <connection-id> [--refresh]",
      coordinator: false,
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
