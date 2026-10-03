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
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      cli: "maia [--json] [--profile <name>] connection detect",
      coordinator: {
        description:
          "Detect the installed Claude Code and Codex CLIs on this Node: binary path and version, sign-in kind (vendor-login, custom-endpoint with its host, none or unknown), the system-default account and whether the executable is approved. Reads nothing secret; a person runs maia setup to use them.",
        destructive: false,
        readOnly: true,
      },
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
      ownReceipt: false,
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
      ownReceipt: false,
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
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      cli: "maia [--json] [--profile <name>] connection list [--limit <1..100>] [--after <cursor>]",
      coordinator: {
        description:
          'List accounts (Connections): claude-code and codex-cli worker accounts and AI gateways (executor "gateway"), with state, slot cap and limitedUntil. First page: omit afterCursor; next page: afterCursor set to the result nextCursor.',
        destructive: false,
        readOnly: true,
      },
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
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      cli: "maia [--json] [--profile <name>] connection usage <connection-id> [--refresh]",
      coordinator: {
        description:
          "Show an account's usage: 5-hour and weekly windows (usedPercent, resetsAt), plan, and reset credits. Set refresh to read the vendor now.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showConnectionUsage" },
  },
  {
    method: "connection.show",
    nodeHandler: "connection",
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
      cli: "maia [--json] [--profile <name>] connection show <connection-id>",
      coordinator: {
        description: "Show one account (Connection).",
        destructive: false,
        readOnly: true,
      },
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showConnection" },
  },
  {
    method: "connection.models.list",
    nodeHandler: "connection",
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
      cli: "maia [--json] [--profile <name>] connection models <connection-id>",
      coordinator: {
        description:
          "List the models a gateway Connection serves, read from the gateway now. Pass an id as model to session_create with that connectionId.",
        destructive: false,
        readOnly: true,
      },
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listConnectionModels" },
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
