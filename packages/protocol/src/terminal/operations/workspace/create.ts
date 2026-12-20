import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.create`: Creates a terminal in a Workspace, or records why this
 * platform cannot run one. Its request is `terminalCreateParametersSchema` and
 * its result `terminalCreateResultSchema`, both in the terminal contract.
 */
export const TERMINAL_CREATE_OPERATION = {
  method: "terminal.create",
  nodeHandler: "terminal",
  policy: {
    confirmation: "trusted-client-required",
    effectClass: "native-reconcilable",
    idempotency: "command-id",
    ownReceipt: true,
    receipt: "required",
    releaseQualified: false,
    revisionGuard: false,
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
  sdk: { client: "local-node", operation: "createTerminal" },
} as const satisfies MaiaFeatureOperationDescriptor;
