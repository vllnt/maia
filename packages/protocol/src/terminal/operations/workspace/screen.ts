import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.screen`: Shows one terminal's current screen: its rows, cursor and
 * title. Its request is `terminalScreenParametersSchema` and its result
 * `terminalScreenResultSchema`, both in the terminal contract.
 */
export const TERMINAL_SCREEN_OPERATION = {
  method: "terminal.screen",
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
  sdk: { client: "local-node", operation: "readTerminalScreen" },
} as const satisfies MaiaFeatureOperationDescriptor;
