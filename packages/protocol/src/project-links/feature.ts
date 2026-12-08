import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * A Project's linked repositories and folders (PROJECT-LINKS). Each Node
 * holds the links made on it: a folder link names a folder on that Node's
 * machine, checked there and nowhere else. A client reads every Node it
 * reaches and merges the answers; no Node reads or relays another's links.
 * A link grants nothing: reaching a linked folder still takes the Node's
 * own authority.
 */
export const PROJECT_LINKS_FEATURE_OPERATIONS = [
  {
    method: "project.links.list",
    nodeHandler: "projectLinks",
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
        reason: "Agent definitions may not read Project links yet.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      operatorOnly: true,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listProjectLinks" },
  },
  {
    method: "project.links.change.preview",
    nodeHandler: "projectLinks",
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
        reason: "A person reviews a Project link change before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewProjectLinkChange" },
  },
  {
    method: "project.links.change.confirm",
    nodeHandler: "projectLinks",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "native-idempotent",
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
        reason: "Only a person confirms Project link changes.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmProjectLinkChange" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const PROJECT_LINKS_FEATURE: MaiaOperationsFeature<
  "project-links",
  typeof PROJECT_LINKS_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "project-links",
  operations: PROJECT_LINKS_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/project-links/v1",
});
