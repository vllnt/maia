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
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      cli: "maia [--json] [--profile <name>] import scan [--source claude,codex] [--since <days>d] [--root <path>] [--include-content] [--limit <1..100>] [--cursor <cursor>]",
      coordinator: false,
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
