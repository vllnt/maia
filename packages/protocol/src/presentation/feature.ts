import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** Bounded portfolio presentation reads. */
export const PRESENTATION_FEATURE_OPERATIONS = [
  {
    method: "presentation.catalog.show",
    nodeHandler: "presentation",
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
      cli: "maia [--json] [--profile <name>] presentation catalog",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showPresentationCatalog" },
  },
  {
    method: "presentation.workspace-directory.show",
    nodeHandler: "presentation",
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
      cli: "maia [--json] [--profile <name>] presentation directory --input-stdin",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showWorkspaceDirectory" },
  },
  {
    method: "presentation.project-list.show",
    nodeHandler: "presentation",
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
      cli: "maia [--json] [--profile <name>] presentation projects --input-stdin",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showProjectList" },
  },
  {
    method: "presentation.session-list.show",
    nodeHandler: "presentation",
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
      cli: "maia [--json] [--profile <name>] presentation sessions --input-stdin",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showSessionList" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const PRESENTATION_FEATURE: MaiaOperationsFeature<
  "presentation",
  typeof PRESENTATION_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "presentation",
  operations: PRESENTATION_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/presentation/v1",
});
