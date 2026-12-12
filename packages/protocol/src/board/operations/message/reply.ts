import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `board.message.reply`: Adds a reply to a thread, a task's thread included.
 * Its request is `boardMessageReplyParametersSchema` and its result
 * `boardMessageReplyResultSchema`, both in the board contract.
 */
export const BOARD_MESSAGE_REPLY_OPERATION = {
  method: "board.message.reply",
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
        "Reply in a board thread, a task's thread included: threadId, text, optional labels and a unique commandId. Refused for an unknown thread and for one in another Workspace.",
      group: "board",
    },
    voice: false,
  },
  sdk: { client: "local-node", operation: "replyToBoardMessage" },
} as const satisfies MaiaFeatureOperationDescriptor;
