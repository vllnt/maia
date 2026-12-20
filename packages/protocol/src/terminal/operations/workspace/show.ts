import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.show`: Shows one terminal. Its request is
 * `terminalShowParametersSchema` and its result `terminalShowResultSchema`,
 * both in the terminal contract.
 */
export const TERMINAL_SHOW_OPERATION = {
  method: "terminal.show",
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
  sdk: { client: "local-node", operation: "showTerminal" },
} as const satisfies MaiaFeatureOperationDescriptor;
