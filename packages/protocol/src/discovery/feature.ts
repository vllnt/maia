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
      agent: {
        access: "unsupported",
        reason:
          "Agent definitions may not request discovered session reads yet.",
      },
      cli: true,
      coordinator: {
        description:
          "List Claude Code and Codex sessions on this machine that Maia did not start: metadata only (ids, directory, repository, last activity, liveness, observed running status), grouped by Git repository. Content fields need includeContentFields. Filters: observed running keeps the sessions a live process shows running; adopted only or none keeps the sessions Maia adopted or did not. Next page: cursor set to the result nextCursor.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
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
      agent: {
        access: "human-only",
        reason:
          "A person reviews this session adoption change before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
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
      agent: {
        access: "human-only",
        reason: "Only a person confirms session adoption changes.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmSessionAdopt" },
  },
  {
    method: "session.detach.preview",
    nodeHandler: "discovery",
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
    primitives: ["preview"],
    projections: {
      agent: {
        access: "human-only",
        reason:
          "A person reviews the release of a Session's claim before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
  {
    method: "session.detach.confirm",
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
      agent: {
        access: "human-only",
        reason: "Only a person releases a Session's claim on a native session.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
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
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request session history reads yet.",
      },
      cli: true,
      coordinator: {
        description:
          "Read a bounded page of a native Claude Code or Codex session's past messages (text and summarized tool calls), by adopted Session or native id. Nothing is stored.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "readSessionHistory" },
  },
  {
    method: "session.history.search",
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
      agent: {
        access: "human-only",
        reason:
          "A person searches their Session transcript from the web or CLI.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "searchSessionHistory" },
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
