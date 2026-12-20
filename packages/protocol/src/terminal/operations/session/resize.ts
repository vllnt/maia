import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.session.resize`: Changes a live terminal's columns and rows under
 * the controller lease. Its request is `liveTerminalResizeParametersSchema` and
 * its result `liveTerminalResizeResultSchema`, both in the live terminal
 * contract.
 */
export const TERMINAL_SESSION_RESIZE_OPERATION = {
  method: "terminal.session.resize",
  nodeHandler: "terminalLive",
  policy: {
    confirmation: "none",
    effectClass: "native-idempotent",
    idempotency: "command-id",
    ownReceipt: true,
    receipt: "required",
    releaseQualified: false,
    revisionGuard: true,
    risk: "reversible",
  },
  primitives: ["receipt"],
  projections: {
    agent: {
      access: "unsupported",
      reason: "Agent definitions may not request terminal changes yet.",
    },
    cli: true,
    coordinator: false,
    desktop: "reviewed-renderer-local-node",
    mobile: false,
    paired: true,
    voice: false,
  },
  sdk: { client: "local-node", operation: "resizeTerminal" },
} as const satisfies MaiaFeatureOperationDescriptor;
