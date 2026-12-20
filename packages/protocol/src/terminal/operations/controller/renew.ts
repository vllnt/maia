import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.controller.renew`: Extends a controller lease. Its request is
 * `liveTerminalControllerRenewParametersSchema` and its result
 * `liveTerminalControllerRenewResultSchema`, both in the live terminal
 * contract.
 */
export const TERMINAL_CONTROLLER_RENEW_OPERATION = {
  method: "terminal.controller.renew",
  nodeHandler: "terminalUnavailable",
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
    cli: false,
    coordinator: false,
    desktop: false,
    mobile: false,
    paired: false,
    voice: false,
  },
  sdk: false,
} as const satisfies MaiaFeatureOperationDescriptor;
