import type { MaiaFeatureOperationDescriptor } from "../../../../feature/descriptor/index.js";

/**
 * `board.task.complete`: Completes a claimed task, with an optional result. Its
 * request is `boardTaskCompleteParametersSchema` and its result
 * `boardTaskCompleteResultSchema`, both in the board contract.
 */
export const BOARD_TASK_COMPLETE_OPERATION = {
  method: "board.task.complete",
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
        "Complete your claimed task with taskId, expectedRevision, claimToken and an optional result text.",
      group: "board",
    },
    voice: false,
  },
  sdk: { client: "local-node", operation: "completeBoardTask" },
} as const satisfies MaiaFeatureOperationDescriptor;
