import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `board.task.delegate.preview`: Previews a delegation, which starts a Session
 * and spends its budget. Its request is
 * `boardTaskDelegatePreviewParametersSchema` and its result
 * `boardTaskDelegatePreviewResultSchema`, both in the board contract.
 */
export const BOARD_TASK_DELEGATE_PREVIEW_OPERATION = {
  method: "board.task.delegate.preview",
  nodeHandler: "board",
  policy: {
    confirmation: "none",
    effectClass: "none",
    idempotency: "none",
    ownReceipt: false,
    receipt: "none",
    releaseQualified: false,
    revisionGuard: true,
    risk: "reversible",
  },
  primitives: ["preview"],
  projections: {
    agent: {
      access: "human-only",
      reason: "A person delegates a task; it starts a Session.",
    },
    cli: true,
    coordinator: false,
    desktop: false,
    mobile: false,
    paired: true,
    voice: false,
  },
  sdk: { client: "local-node", operation: "previewDelegateBoardTask" },
} as const satisfies MaiaFeatureOperationDescriptor;
