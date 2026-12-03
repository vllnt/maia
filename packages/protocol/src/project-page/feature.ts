import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * Project Pages (PROJECT-PAGES P1): typed documents people and agents keep
 * per Project. Every write names the revision it expects and carries a
 * command ID, writes a receipt and a revision, and needs no confirmation:
 * history and restore undo any change, and archive never deletes (O1, O4).
 * No CLI command (P5), agent tool (P6) or screen (P7) reaches them yet.
 */
export const PROJECT_PAGE_FEATURE_OPERATIONS = [
  {
    method: "project.page.list",
    nodeHandler: "projectPage",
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
        reason: "The Page agent tools arrive with slice P6.",
      },
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listProjectPages" },
  },
  {
    method: "project.page.show",
    nodeHandler: "projectPage",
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
        reason: "The Page agent tools arrive with slice P6.",
      },
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showProjectPage" },
  },
  {
    method: "project.page.history",
    nodeHandler: "projectPage",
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
        reason: "The Page agent tools arrive with slice P6.",
      },
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listProjectPageHistory" },
  },
  {
    method: "project.page.create",
    nodeHandler: "projectPage",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: false,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "The Page agent tools arrive with slice P6.",
      },
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "createProjectPage" },
  },
  {
    method: "project.page.patch",
    nodeHandler: "projectPage",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "The Page agent tools arrive with slice P6.",
      },
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "patchProjectPage" },
  },
  {
    method: "project.page.reorder",
    nodeHandler: "projectPage",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "The Page agent tools arrive with slice P6.",
      },
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "reorderProjectPages" },
  },
  {
    method: "project.page.archive",
    nodeHandler: "projectPage",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "The Page agent tools arrive with slice P6.",
      },
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "archiveProjectPage" },
  },
  {
    method: "project.page.restore",
    nodeHandler: "projectPage",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "The Page agent tools arrive with slice P6.",
      },
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "restoreProjectPage" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const PROJECT_PAGE_FEATURE: MaiaOperationsFeature<
  "project-page",
  typeof PROJECT_PAGE_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "project-page",
  operations: PROJECT_PAGE_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/project-page/v1",
});
