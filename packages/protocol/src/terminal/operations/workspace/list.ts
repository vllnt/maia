import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.list`: Lists a Workspace's terminals, in pages. Its request is
 * `terminalListParametersSchema` and its result `terminalListResultSchema`,
 * both in the terminal contract.
 */
export const TERMINAL_LIST_OPERATION = {
  method: "terminal.list",
  nodeHandler: "terminal",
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
      reason: "Agent definitions may not request terminal reads yet.",
    },
    cli: true,
    coordinator: false,
    desktop: "reviewed-renderer-local-node",
    mobile: false,
    paired: true,
    voice: false,
  },
  sdk: { client: "local-node", operation: "listTerminals" },
} as const satisfies MaiaFeatureOperationDescriptor;
