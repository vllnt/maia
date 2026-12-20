import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.controller.release`: Gives up a controller lease. Its request is
 * `liveTerminalControllerReleaseParametersSchema` and its result
 * `liveTerminalControllerReleaseResultSchema`, both in the live terminal
 * contract.
 */
export const TERMINAL_CONTROLLER_RELEASE_OPERATION = {
  method: "terminal.controller.release",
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
  sdk: { client: "local-node", operation: "releaseTerminalController" },
} as const satisfies MaiaFeatureOperationDescriptor;
