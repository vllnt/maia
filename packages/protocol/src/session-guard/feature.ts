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
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request project guard reads yet.",
      },
      cli: true,
      coordinator: {
        description:
          "Show a Project's fan-out guards: the depth of child Sessions, live children per parent Session, messages per Session per minute and leases per Session. Revision 0 means the defaults; only a person changes them.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      session: {
        group: "project",
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "showProjectGuard" },
  },
  {
    method: "project.guard.preview",
    nodeHandler: "projectGuard",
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
          "A person reviews this project guard change before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewProjectGuard" },
  },
  {
    method: "project.guard.confirm",
    nodeHandler: "projectGuard",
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
        reason: "Only a person confirms project guard changes.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmProjectGuard" },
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
