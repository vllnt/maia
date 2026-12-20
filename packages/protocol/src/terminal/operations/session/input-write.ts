import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.input.write`: Writes input bytes to a live terminal under the
 * controller lease. Its request is `liveTerminalWriteParametersSchema` and its
 * result `liveTerminalWriteResultSchema`, both in the live terminal contract.
 */
export const TERMINAL_INPUT_WRITE_OPERATION = {
  method: "terminal.input.write",
  nodeHandler: "terminalLive",
  policy: {
    confirmation: "trusted-client-required",
    effectClass: "external-uncertain",
    idempotency: "command-id",
    ownReceipt: true,
    receipt: "required",
    releaseQualified: false,
    revisionGuard: true,
    risk: "consequential",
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
  sdk: { client: "local-node", operation: "writeTerminalInput" },
} as const satisfies MaiaFeatureOperationDescriptor;
