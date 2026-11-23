import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * The digest-pinned skills set of a Workspace on one Node (X1, D-234). A client
 * reads a Git commit, fans out to every Node it holds a credential for, and each
 * Node previews, then a person confirms, then that Node applies the set and
 * writes its own receipt. The plan lists a local edit and the Node never
 * overwrites it; the Node never reads a private skill. The CLI projection follows in a later slice.
 */
export const SKILLS_SYNC_FEATURE_OPERATIONS = [
  {
    method: "skills.sync.show",
    nodeHandler: "skillsSync",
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
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showSkillsSync" },
  },
  {
    method: "skills.sync.preview",
    nodeHandler: "skillsSync",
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
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewSkillsSync" },
  },
  {
    method: "skills.sync.confirm",
    nodeHandler: "skillsSync",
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
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmSkillsSync" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const SKILLS_SYNC_FEATURE: MaiaOperationsFeature<
  "skills-sync",
  typeof SKILLS_SYNC_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "skills-sync",
  operations: SKILLS_SYNC_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/skills-sync/v1",
});
