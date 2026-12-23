import type { MaiaFeatureOperationDescriptor } from "../../../../feature/descriptor/index.js";

/**
 * `board.task.release`: Gives a claimed task back as `ready`. Its request is
 * `boardTaskReleaseParametersSchema` and its result
 * `boardTaskReleaseResultSchema`, both in the board contract.
 */
export const BOARD_TASK_RELEASE_OPERATION = {
  method: "board.task.release",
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
        "Give a claimed task back to the board (ready again) with taskId, expectedRevision and claimToken.",
      group: "board",
    },
    voice: false,
  },
  sdk: { client: "local-node", operation: "releaseBoardTask" },
} as const satisfies MaiaFeatureOperationDescriptor;
