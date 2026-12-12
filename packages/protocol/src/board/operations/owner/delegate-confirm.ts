import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `board.task.delegate.confirm`: Delegates a task under a person's confirmation
 * of that exact preview. Its request is
 * `boardTaskDelegateConfirmParametersSchema` and its result
 * `boardTaskDelegateConfirmResultSchema`, both in the board contract.
 */
export const BOARD_TASK_DELEGATE_CONFIRM_OPERATION = {
  method: "board.task.delegate.confirm",
  nodeHandler: "board",
  policy: {
    confirmation: "trusted-client-required",
    effectClass: "native-reconcilable",
    idempotency: "command-id",
    ownReceipt: true,
    receipt: "required",
    releaseQualified: false,
    revisionGuard: true,
    risk: "consequential",
  },
  primitives: ["confirmation", "receipt", "task"],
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
  sdk: { client: "local-node", operation: "confirmDelegateBoardTask" },
} as const satisfies MaiaFeatureOperationDescriptor;
