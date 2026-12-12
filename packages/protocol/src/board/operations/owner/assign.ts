import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `board.task.assign`: Keeps a task for one Agent or person, or returns it to
 * the pool; another assign undoes it. Its request is
 * `boardTaskAssignParametersSchema` and its result
 * `boardTaskAssignResultSchema`, both in the board contract.
 */
export const BOARD_TASK_ASSIGN_OPERATION = {
  method: "board.task.assign",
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
  sdk: { client: "local-node", operation: "assignBoardTask" },
} as const satisfies MaiaFeatureOperationDescriptor;
