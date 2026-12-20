import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.session.signal`: Sends one of the signals its schema admits to a
 * live terminal under the controller lease. Its request is
 * `liveTerminalSignalParametersSchema` and its result
 * `liveTerminalSignalResultSchema`, both in the live terminal contract.
 */
export const TERMINAL_SESSION_SIGNAL_OPERATION = {
  method: "terminal.session.signal",
  nodeHandler: "terminalLive",
  policy: {
    confirmation: "trusted-client-required",
    effectClass: "external-uncertain",
    idempotency: "command-id",
    ownReceipt: true,
    receipt: "required",
    releaseQualified: false,
    revisionGuard: true,
    risk: "destructive",
  },
  primitives: ["confirmation", "receipt"],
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
  sdk: { client: "local-node", operation: "signalTerminal" },
} as const satisfies MaiaFeatureOperationDescriptor;
