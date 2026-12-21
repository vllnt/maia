import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.observer.check`: Returns an observer's next events, waiting a
 * bounded time for them, and renews its lease. Its request is
 * `liveTerminalObserverCheckParametersSchema` and its result
 * `liveTerminalObserverCheckResultSchema`, both in the live terminal contract.
 */
export const TERMINAL_OBSERVER_CHECK_OPERATION = {
  method: "terminal.observer.check",
  nodeHandler: "terminalUnavailable",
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
    cli: false,
    coordinator: false,
    desktop: false,
    mobile: false,
    paired: false,
    voice: false,
  },
  sdk: false,
} as const satisfies MaiaFeatureOperationDescriptor;
