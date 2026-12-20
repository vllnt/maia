import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.mutation.reconcile`: Finds out what happened to a terminal mutation
 * whose outcome is unknown. Its request is
 * `liveTerminalReconcileParametersSchema` and its result
 * `liveTerminalReconcileResultSchema`, both in the live terminal contract.
 */
export const TERMINAL_MUTATION_RECONCILE_OPERATION = {
  method: "terminal.mutation.reconcile",
  nodeHandler: "terminalUnavailable",
  policy: {
    confirmation: "none",
    effectClass: "native-reconcilable",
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
    cli: false,
    coordinator: false,
    desktop: false,
    mobile: false,
    paired: false,
    voice: false,
  },
  sdk: false,
} as const satisfies MaiaFeatureOperationDescriptor;
