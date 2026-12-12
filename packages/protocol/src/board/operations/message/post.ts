import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `board.message.post`: Starts a thread at a path. Its request is
 * `boardMessagePostParametersSchema` and its result
 * `boardMessagePostResultSchema`, both in the board contract.
 */
export const BOARD_MESSAGE_POST_OPERATION = {
  method: "board.message.post",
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
  primitives: ["message", "receipt"],
  projections: {
    agent: {
      access: "unsupported",
      reason: "Agent definitions may not request board message changes yet.",
    },
    cli: true,
    coordinator: false,
    desktop: false,
    mobile: false,
    paired: true,
    session: {
      description:
        "Start a discussion thread on your Workspace's board: workspaceId, path (such as dev or security/triage), text, optional labels [{key,value}] and a unique commandId. It is a thread, not a task. Returns the thread id.",
      group: "board",
    },
    voice: false,
  },
  sdk: { client: "local-node", operation: "postBoardMessage" },
} as const satisfies MaiaFeatureOperationDescriptor;
