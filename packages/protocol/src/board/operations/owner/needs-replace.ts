import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `board.task.needs.replace`: Replaces what a task waits on; another replace
 * undoes it. Its request is `boardTaskNeedsReplaceParametersSchema` and its
 * result `boardTaskNeedsReplaceResultSchema`, both in the board contract.
 */
export const BOARD_TASK_NEEDS_REPLACE_OPERATION = {
  method: "board.task.needs.replace",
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
    voice: false,
  },
  sdk: { client: "local-node", operation: "replaceBoardTaskNeeds" },
} as const satisfies MaiaFeatureOperationDescriptor;
