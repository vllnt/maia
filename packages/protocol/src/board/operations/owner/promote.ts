import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `board.task.promote`: Turns a thread into a task; a cancel undoes it. Its
 * request is `boardTaskPromoteParametersSchema` and its result
 * `boardTaskPromoteResultSchema`, both in the board contract.
 */
export const BOARD_TASK_PROMOTE_OPERATION = {
  method: "board.task.promote",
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
  sdk: { client: "local-node", operation: "promoteBoardThread" },
} as const satisfies MaiaFeatureOperationDescriptor;
