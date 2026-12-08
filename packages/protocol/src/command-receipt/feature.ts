import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** Command receipt reads for reconciling consequential work. */
export const RECEIPT_FEATURE_OPERATIONS = [
  {
    method: "receipt.get",
    nodeHandler: "projectWorkspace",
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
    primitives: ["read", "receipt"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request receipt reads yet.",
      },
      cli: true,
      coordinator: {
        description:
          "Show the receipt of a command id; use it before retrying after an unknown outcome. A denied proposal's command id shows the person's denial and reason.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "getReceipt" },
  },
  {
    method: "receipt.list",
    nodeHandler: "projectWorkspace",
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
    primitives: ["read", "receipt"],
    projections: {
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request receipt reads yet.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listReceipts" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const RECEIPT_FEATURE: MaiaOperationsFeature<
  "receipt",
  typeof RECEIPT_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "receipt",
  operations: RECEIPT_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/receipt/v1",
});
