import type { MaiaFeatureOperationDescriptor } from "../../../../feature/descriptor/index.js";

/**
 * `board.task.renew`: Extends the lease of a claim the caller holds. Its
 * request is `boardTaskRenewParametersSchema` and its result
 * `boardTaskRenewResultSchema`, both in the board contract.
 */
export const BOARD_TASK_RENEW_OPERATION = {
  method: "board.task.renew",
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
        "Extend your claim's lease with taskId, expectedRevision, claimToken and a unique commandId. claim_lost means the task is no longer yours: stop working on it.",
      group: "board",
    },
    voice: false,
  },
  sdk: { client: "local-node", operation: "renewBoardTask" },
} as const satisfies MaiaFeatureOperationDescriptor;
