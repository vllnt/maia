import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.observer.detach`: Detaches an observer from a live terminal. Its
 * request is `liveTerminalObserverDetachParametersSchema` and its result
 * `liveTerminalObserverDetachResultSchema`, both in the live terminal contract.
 */
export const TERMINAL_OBSERVER_DETACH_OPERATION = {
  method: "terminal.observer.detach",
  nodeHandler: "terminalUnavailable",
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
    cli: false,
    coordinator: false,
    desktop: false,
    mobile: false,
    paired: false,
    voice: false,
  },
  sdk: false,
} as const satisfies MaiaFeatureOperationDescriptor;
