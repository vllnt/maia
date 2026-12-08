import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * The tools the Node shows one Session (TS-1): a Session reads the groups
 * the Node offers it and loads them, and an operator reads what a named
 * Session starts with. Showing is not granting; the role gate answers every
 * call.
 */
export const SESSION_TOOL_FEATURE_OPERATIONS = [
  {
    method: "session.tools.show",
    nodeHandler: "sessionTools",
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
        reason:
          "Agent definitions may not request tool listings; a Session reads its own through its credential.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      session: {
        description:
          "Load Maia tool groups: board (tasks, threads), browser, fork, inbox (must-read texts), mailbox (Session messages), pages, project (Sessions, knowledge), pulls (linked pull requests), routines (Project routines), runtime (ports, Node status), secrets, triggers, and spawn, children, goals and queue for child Sessions. Pass load: [group, ...] to add those tools. Omit load to list available groups and tools.",
        group: "core",
        readOnly: true,
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const SESSION_TOOL_FEATURE: MaiaOperationsFeature<
  "session-tool",
  typeof SESSION_TOOL_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "session-tool",
  operations: SESSION_TOOL_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/session-tool/v1",
});
