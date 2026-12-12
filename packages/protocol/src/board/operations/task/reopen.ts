import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `board.task.reopen`: Reopens a `completed`, `failed` or `cancelled` task. Its
 * request is `boardTaskReopenParametersSchema` and its result
 * `boardTaskReopenResultSchema`, both in the board contract.
 */
export const BOARD_TASK_REOPEN_OPERATION = {
  method: "board.task.reopen",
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
  sdk: { client: "local-node", operation: "reopenBoardTask" },
} as const satisfies MaiaFeatureOperationDescriptor;
