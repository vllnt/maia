import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** Names, ID prefixes and the current folder resolved to exact IDs by the Node. */
export const REFERENCE_FEATURE_OPERATIONS = [
  {
    method: "reference.resolve",
    nodeHandler: "reference",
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
        reason: "Agent definitions may not request reference reads yet.",
      },
      cli: true,
      coordinator: {
        description:
          'Resolve what a person called a Session, Project, Workspace, Connection or Container (a full ID, an ID prefix of at least 4 hex digits, or a unique name or Session title) to its exact ID. "ambiguous" lists the candidates; pass the exact ID to every other tool. Without reference, a project or workspace kind resolves the folder at path, else the selected Workspace.',
        destructive: false,
        readOnly: true,
      },
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const REFERENCE_FEATURE: MaiaOperationsFeature<
  "reference",
  typeof REFERENCE_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "reference",
  operations: REFERENCE_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/reference/v1",
});
