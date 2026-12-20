import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.session.close`: Closes a live terminal under the controller lease.
 * Its request is `liveTerminalCloseParametersSchema` and its result
 * `liveTerminalCloseResultSchema`, both in the live terminal contract.
 */
export const TERMINAL_SESSION_CLOSE_OPERATION = {
  method: "terminal.session.close",
  nodeHandler: "terminalLive",
  policy: {
    confirmation: "trusted-client-required",
    effectClass: "native-reconcilable",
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
  sdk: { client: "local-node", operation: "closeTerminal" },
} as const satisfies MaiaFeatureOperationDescriptor;
