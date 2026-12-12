import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `board.task.create`: Posts a task at a path, with its root message and needs.
 * Its request is `boardTaskCreateParametersSchema` and its result
 * `boardTaskCreateResultSchema`, both in the board contract.
 */
export const BOARD_TASK_CREATE_OPERATION = {
  method: "board.task.create",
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
    desktop: "reviewed-renderer-local-node",
    mobile: false,
    paired: true,
    session: {
      description:
        "Post a task to your Workspace's board: workspaceId, path (such as dev or security/triage), text, optional labels [{key,value}], optional needs [task ids] and a unique commandId. It starts ready, or waiting until every task it needs completes.",
      group: "board",
    },
    voice: false,
  },
  sdk: { client: "local-node", operation: "createBoardTask" },
} as const satisfies MaiaFeatureOperationDescriptor;
