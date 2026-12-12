import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `board.task.cancel`: Cancels an open task; `board.task.reopen` undoes it. Its
 * request is `boardTaskCancelParametersSchema` and its result
 * `boardTaskCancelResultSchema`, both in the board contract.
 */
export const BOARD_TASK_CANCEL_OPERATION = {
  method: "board.task.cancel",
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
    desktop: "reviewed-renderer-local-node",
    mobile: false,
    paired: true,
    voice: false,
  },
  sdk: { client: "local-node", operation: "cancelBoardTask" },
} as const satisfies MaiaFeatureOperationDescriptor;
