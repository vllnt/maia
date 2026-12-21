import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.read`: Reads one terminal's output after a cursor, in pages. Its
 * request is `terminalReadParametersSchema` and its result
 * `terminalReadResultSchema`, both in the terminal contract.
 */
export const TERMINAL_READ_OPERATION = {
  method: "terminal.read",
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
  sdk: { client: "local-node", operation: "readTerminal" },
} as const satisfies MaiaFeatureOperationDescriptor;
