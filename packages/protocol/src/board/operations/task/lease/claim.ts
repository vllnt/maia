import type { MaiaFeatureOperationDescriptor } from "../../../../feature/descriptor/index.js";

/**
 * `board.task.claim`: Claims one task at its revision, or the next ready task,
 * under a lease. Its request is `boardTaskClaimParametersSchema` and its result
 * `boardTaskClaimResultSchema`, both in the board contract.
 */
export const BOARD_TASK_CLAIM_OPERATION = {
  method: "board.task.claim",
  nodeHandler: "board",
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
  primitives: ["receipt", "task"],
  projections: {
    agent: {
      access: "unsupported",
      reason: "Agent definitions may not request board task changes yet.",
    },
    cli: true,
    coordinator: false,
    desktop: false,
    mobile: false,
    paired: true,
    session: {
      description:
        "Claim a board task before you work on it: taskId with expectedRevision, or workspaceId with path (and optional labels) for the next ready task there. Keep the returned claimToken; the lease runs 300 seconds unless leaseSeconds (30 to 3600) says otherwise. Refused with board_no_ready_task when nothing is ready.",
      group: "board",
    },
    voice: false,
  },
  sdk: { client: "local-node", operation: "claimBoardTask" },
} as const satisfies MaiaFeatureOperationDescriptor;
