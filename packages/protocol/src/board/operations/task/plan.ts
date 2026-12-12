import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `board.task.plan`: Creates the tasks of a plan at once, under one command ID.
 * Its request is `boardTaskPlanParametersSchema` and its result
 * `boardTaskPlanResultSchema`, both in the board contract.
 */
export const BOARD_TASK_PLAN_OPERATION = {
  method: "board.task.plan",
  nodeHandler: "board",
  policy: {
    confirmation: "none",
    effectClass: "native-idempotent",
    idempotency: "command-id",
    ownReceipt: true,
    receipt: "required",
    releaseQualified: false,
    revisionGuard: false,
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
    voice: false,
  },
  sdk: { client: "local-node", operation: "planBoardTasks" },
} as const satisfies MaiaFeatureOperationDescriptor;
