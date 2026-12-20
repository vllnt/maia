import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.observer.attach`: Attaches an observer to a live terminal and
 * returns a snapshot of it. Its request is
 * `liveTerminalObserverAttachParametersSchema` and its result
 * `liveTerminalObserverAttachResultSchema`, both in the live terminal contract.
 */
export const TERMINAL_OBSERVER_ATTACH_OPERATION = {
  method: "terminal.observer.attach",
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
