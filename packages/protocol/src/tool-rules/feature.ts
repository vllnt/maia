import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * A Project's allow, ask and deny rules for its agents' commands and file
 * changes. A person changes them by editing the versioned rules file; the
 * Node reads them.
 */
export const TOOL_RULES_FEATURE_OPERATIONS = [
  {
    method: "project.tool-rules.show",
    nodeHandler: "toolRules",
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
        reason: "Agent definitions may not request tool rule reads yet.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const TOOL_RULES_FEATURE: MaiaOperationsFeature<
  "tool-rules",
  typeof TOOL_RULES_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "tool-rules",
  operations: TOOL_RULES_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/tool-rules/v1",
});
