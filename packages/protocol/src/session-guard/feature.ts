import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** A Project's fan-out guards; a person previews and changes them. */
export const PROJECT_GUARD_FEATURE_OPERATIONS = [
  {
    method: "project.guard.show",
    nodeHandler: "projectGuard",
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
      cli: "maia [--json] [--profile <name>] project guard show <project-id>",
      coordinator: {
        description:
          "Show a Project's fan-out guards: the depth of child Sessions, live children per parent Session, messages per Session per minute and leases per Session. Revision 0 means the defaults; only a person changes them.",
        destructive: false,
        readOnly: true,
      },
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showProjectGuard" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const PROJECT_GUARD_FEATURE: MaiaOperationsFeature<
  "project-guard",
  typeof PROJECT_GUARD_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "project-guard",
  operations: PROJECT_GUARD_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/project-guard/v1",
});
