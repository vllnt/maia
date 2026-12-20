import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.wait`: Waits until a terminal exits, prints a pattern or goes
 * quiet, or the wait times out. Its request is `terminalWaitParametersSchema`
 * and its result `terminalWaitResultSchema`, both in the terminal contract.
 */
export const TERMINAL_WAIT_OPERATION = {
  method: "terminal.wait",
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
    desktop: false,
    mobile: false,
    paired: true,
    voice: false,
  },
  sdk: { client: "local-node", operation: "waitTerminal" },
} as const satisfies MaiaFeatureOperationDescriptor;
