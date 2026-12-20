import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.controller.request`: Asks to control a live terminal and joins its
 * queue of controller requests. Its request is
 * `liveTerminalControllerRequestParametersSchema` and its result
 * `liveTerminalControllerRequestResultSchema`, both in the live terminal
 * contract.
 */
export const TERMINAL_CONTROLLER_REQUEST_OPERATION = {
  method: "terminal.controller.request",
  nodeHandler: "terminalLive",
  policy: {
    confirmation: "none",
    effectClass: "native-idempotent",
    idempotency: "command-id",
    ownReceipt: true,
    receipt: "required",
    releaseQualified: false,
    revisionGuard: false,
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
  sdk: { client: "local-node", operation: "requestTerminalController" },
} as const satisfies MaiaFeatureOperationDescriptor;
