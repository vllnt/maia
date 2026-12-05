import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../../feature/descriptor/index.js";

/**
 * Installing and updating a supported coding CLI (Claude Code, Codex) for
 * the person, per user and without admin rights: a preview names the exact
 * release and folder, one confirmation runs it, and the Node approves the
 * installed binary through the integration plan and apply path.
 */
export const HARNESS_INSTALL_FEATURE_OPERATIONS = [
  {
    method: "harness.install.preview",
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
      agent: {
        access: "human-only",
        reason:
          "A person reviews this CLI install or update before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewHarnessInstall" },
  },
  {
    method: "harness.install.confirm",
    nodeHandler: "connection",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "external-uncertain",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason: "Only a person confirms a CLI install or update.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmHarnessInstall" },
  },
  {
    method: "harness.update.preview",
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
      agent: {
        access: "human-only",
        reason:
          "A person reviews this CLI install or update before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewHarnessUpdate" },
  },
  {
    method: "harness.update.confirm",
    nodeHandler: "connection",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "external-uncertain",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason:
          "Only a person confirms, or the Node's automation actor for a CLI whose person turned automatic updates on.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmHarnessUpdate" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const HARNESS_INSTALL_FEATURE: MaiaOperationsFeature<
  "harness-install",
  typeof HARNESS_INSTALL_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "harness-install",
  operations: HARNESS_INSTALL_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/harness-install/v1",
});
