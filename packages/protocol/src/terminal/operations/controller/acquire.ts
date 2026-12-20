import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * Takes control of a live terminal for a ready controller request, under a
 * lease. Its request is
 * `liveTerminalControllerAcquireParametersSchema` and its result
 * `liveTerminalControllerAcquireResultSchema`, both in the live terminal
 * contract.
 */
export const TERMINAL_CONTROLLER_ACQUIRE_OPERATION = {
  method: "terminal.controller.acquire",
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
  sdk: { client: "local-node", operation: "acquireTerminalController" },
} as const satisfies MaiaFeatureOperationDescriptor;
