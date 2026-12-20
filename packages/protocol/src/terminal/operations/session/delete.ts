import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.session.delete`: Deletes a terminal at its revision. Its request is
 * `liveTerminalDeleteParametersSchema` and its result
 * `liveTerminalDeleteResultSchema`, both in the live terminal contract.
 */
export const TERMINAL_SESSION_DELETE_OPERATION = {
  method: "terminal.session.delete",
  nodeHandler: "terminalUnavailable",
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
    cli: false,
    coordinator: false,
    desktop: false,
    mobile: false,
    paired: false,
    voice: false,
  },
  sdk: false,
} as const satisfies MaiaFeatureOperationDescriptor;
