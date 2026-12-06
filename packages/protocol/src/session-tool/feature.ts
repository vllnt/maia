import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * The tools the Node shows one Session (TS-1): a Session reads the groups
 * the Node offers it and loads them. Showing is not granting; the role gate
 * answers every call.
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
      cli: false,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      session: {
        description:
          "Load more Maia tools. Your tool list starts small; the rest come in groups: board (tasks, threads), browser, fork, inbox (must-read texts for your user), mailbox (Session messages), pages, project (Sessions, knowledge), pulls (linked pull requests), routines (your Project's routines), runtime (ports, Node status), secrets, and for child Sessions spawn, children, goals and queue. Pass load: [group, ...] and those tools join your tool list at once. With no load it lists the groups this Session is offered and the tools in each.",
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
