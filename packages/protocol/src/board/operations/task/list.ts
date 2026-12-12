import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `board.task.list`: Lists the tasks of a Workspace, of the tasks a Session
 * holds, or of a Project. Its request is `boardTaskListParametersSchema` and
 * its result `boardTaskListResultSchema`, both in the board contract.
 */
export const BOARD_TASK_LIST_OPERATION = {
  method: "board.task.list",
  nodeHandler: "board",
  policy: {
    confirmation: "none",
    effectClass: "none",
    idempotency: "none",
    ownReceipt: false,
    receipt: "none",
    releaseQualified: false,
    revisionGuard: false,
    risk: "read",
  },
  primitives: ["read"],
  projections: {
    agent: {
      access: "unsupported",
      reason: "Agent definitions may not request board task reads yet.",
    },
    cli: true,
    coordinator: false,
    desktop: "reviewed-renderer-local-node",
    mobile: false,
    paired: true,
    session: {
      description:
        "List your Workspace's board tasks, oldest first: workspaceId, sessionId (the tasks that Session holds) projectId (the tasks its Sessions hold) or inProjectId (every task of its Workspaces), optional path (with the paths below it), state, labels, limit (at most 100) and afterCursor from the last nextCursor.",
      group: "board",
      readOnly: true,
    },
    voice: false,
  },
  sdk: { client: "local-node", operation: "listBoardTasks" },
} as const satisfies MaiaFeatureOperationDescriptor;
