import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.observer.resync`: Returns a fresh snapshot after a gap in an
 * observer's events. Its request is
 * `liveTerminalObserverResyncParametersSchema` and its result
 * `liveTerminalObserverResyncResultSchema`, both in the live terminal contract.
 */
export const TERMINAL_OBSERVER_RESYNC_OPERATION = {
  method: "terminal.observer.resync",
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
