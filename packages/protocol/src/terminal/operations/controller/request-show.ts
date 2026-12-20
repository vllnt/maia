import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.controller.request.show`: Shows a controller request and its state
 * in the queue. Its request is
 * `liveTerminalControllerRequestShowParametersSchema` and its result
 * `liveTerminalControllerRequestShowResultSchema`, both in the live terminal
 * contract.
 */
export const TERMINAL_CONTROLLER_REQUEST_SHOW_OPERATION = {
  method: "terminal.controller.request.show",
  nodeHandler: "terminalLive",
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
  sdk: { client: "local-node", operation: "showTerminalControllerRequest" },
} as const satisfies MaiaFeatureOperationDescriptor;
