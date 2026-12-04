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
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request approval reads yet.",
      },
      cli: true,
      coordinator: {
        description:
          "List what workers wait on a person for: command and patch approvals, tool calls outside their profile and questions, pending by default (pendingOnly false adds resolved ones), optionally for one Session. A person answers them, or you do through approval_respond where the Project grants it; otherwise tell the user what is waiting.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      session: {
        description:
          "List what one of your child Sessions waits on: pass its sessionId (required). Answer its questions with approval_respond; approvals of commands, patches and tool calls stay with a person.",
        group: "children",
        reach: "children",
      },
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
      agent: {
        access: "unsupported",
        reason: "Agent definitions may not request approval reads yet.",
      },
      cli: true,
      coordinator: {
        description:
          "Show one approval request: the exact command, patch summary, tool call or question, its Session, turn, expiry and how it was resolved.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      session: {
        group: "children",
        reach: "children",
      },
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
      agent: {
        access: "human-only",
        reason: "Only a person answers an approval request.",
      },
      cli: true,
      coordinator: {
        description:
          "Answer a pending approval or question with the requestDigest from approval_show and a unique commandId: decision answer for a question, approve, approve_for_session or deny where the Project's approval grant for coordinators allows it (default none, refused with role_denied; a person sets it with maia project guard set). The receipt names the coordinator.",
        destructive: true,
        readOnly: false,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      session: {
        description:
          "Answer a question one of your child Sessions asks, with decision answer, your answer text, the requestDigest from approval_show and a unique commandId. Refused for an approval, a denial and any Session that is not your child; the receipt names you.",
        destructive: false,
        group: "children",
        reach: "children",
      },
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
