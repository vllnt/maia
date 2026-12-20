import type { MaiaFeatureOperationDescriptor } from "../../../feature/descriptor/index.js";

/**
 * `terminal.events.list`: Lists one terminal's events after a cursor, in pages.
 * Its request is `terminalEventsListParametersSchema` and its result
 * `terminalEventsListResultSchema`, both in the terminal contract.
 */
export const TERMINAL_EVENTS_LIST_OPERATION = {
  method: "terminal.events.list",
  nodeHandler: "terminal",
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
  sdk: { client: "local-node", operation: "listTerminalEvents" },
} as const satisfies MaiaFeatureOperationDescriptor;
