import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * What Desktop onboarding needs from native session discovery (D-078): the
 * metadata scan, and adoption as a preview, then a native confirmation.
 * History reads stay with the CLI and the coordinator.
 */
export const DISCOVERY_FEATURE_OPERATIONS = [
  {
    method: "discovery.sessions.list",
    nodeHandler: "discovery",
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
      cli: "maia [--json] [--profile <name>] import scan [--source claude,codex] [--since <days>d] [--root <path>] [--include-content] [--limit <1..100>] [--cursor <cursor>]",
      coordinator: {
        description:
          "List Claude Code and Codex sessions on this machine that Maia did not start: metadata only (ids, directory, repository, last activity, live or ended), grouped by Git repository. Content fields need includeContentFields. Next page: cursor set to the result nextCursor.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listDiscoveredSessions" },
  },

  {
    method: "session.adopt.preview",
    nodeHandler: "discovery",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "command-id",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "reversible",
    },
    primitives: ["preview"],
    projections: {
      cli: "maia [--json] [--profile <name>] session adopt <claude|codex>:<native-id> --workspace <workspace-id> [--attest-ended] [--command-id <id>]",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewSessionAdopt" },
  },
  {
    method: "session.adopt.confirm",
    nodeHandler: "discovery",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: false,
      risk: "consequential",
    },
    primitives: ["confirmation", "receipt"],
    projections: {
      cli: "maia [--json] [--profile <name>] session adopt-confirm <adopt-preview-id>",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmSessionAdopt" },
  },
  {
    method: "session.history.read",
    nodeHandler: "discovery",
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
      cli: "maia [--json] [--profile <name>] session history <session-id|claude:<id>|codex:<id>> [--offset <n>] [--limit <1..50>]",
      coordinator: {
        description:
          "Read a bounded page of a native Claude Code or Codex session's past messages (text and summarized tool calls), by adopted Session or native id. Nothing is stored.",
        destructive: false,
        readOnly: true,
      },
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "readSessionHistory" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const DISCOVERY_FEATURE: MaiaOperationsFeature<
  "discovery",
  typeof DISCOVERY_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "discovery",
  operations: DISCOVERY_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/discovery/v1",
});
