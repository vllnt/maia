import type { MaiaFeatureOperationDescriptor } from "../../../../feature/descriptor/index.js";

/**
 * `board.task.fail`: Fails a claimed task with a reason. Its request is
 * `boardTaskFailParametersSchema` and its result `boardTaskFailResultSchema`,
 * both in the board contract.
 */
export const BOARD_TASK_FAIL_OPERATION = {
  method: "board.task.fail",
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
        "Fail your claimed task with taskId, expectedRevision, claimToken and the reason.",
      group: "board",
    },
    voice: false,
  },
  sdk: { client: "local-node", operation: "failBoardTask" },
} as const satisfies MaiaFeatureOperationDescriptor;
