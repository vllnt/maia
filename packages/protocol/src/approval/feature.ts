import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** What workers wait on a person for, and a person's decision. */
export const APPROVAL_FEATURE_OPERATIONS = [
  {
    method: "approval.list",
    nodeHandler: "approval",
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
      cli: "maia [--json] [--profile <name>] approvals list [--session <session-id>] [--all] [--limit <1..50>]",
      coordinator: {
        description:
          "List what workers wait on a person for: command and patch approvals, tool calls outside their profile and questions, pending by default (pendingOnly false adds resolved ones), optionally for one Session. Only a person answers them, with maia approve, deny or answer; tell the user what is waiting.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listApprovals" },
  },
  {
    method: "approval.show",
    nodeHandler: "approval",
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
      cli: "maia [--json] [--profile <name>] approvals show <approval-id>",
      coordinator: {
        description:
          "Show one approval request: the exact command, patch summary, tool call or question, its Session, turn, expiry and how it was resolved.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showApproval" },
  },
  {
    method: "approval.respond",
    nodeHandler: "approval",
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
      cli: "maia [--json] [--profile <name>] approve <approval-id> [--for-session] [--command-id <id>]",
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "respondToApproval" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const APPROVAL_FEATURE: MaiaOperationsFeature<
  "approval",
  typeof APPROVAL_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "approval",
  operations: APPROVAL_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/approval/v1",
});
