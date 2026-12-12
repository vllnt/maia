import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `board.task.update`: Changes a task's text, labels, path or priority, or
 * accepts it from triage; another update undoes it. Its request is
 * `boardTaskUpdateParametersSchema` and its result
 * `boardTaskUpdateResultSchema`, both in the board contract.
 */
export const BOARD_TASK_UPDATE_OPERATION = {
  method: "board.task.update",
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
  sdk: { client: "local-node", operation: "updateBoardTask" },
} as const satisfies MaiaFeatureOperationDescriptor;
