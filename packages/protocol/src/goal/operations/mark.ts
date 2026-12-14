import type { MaiaFeatureOperationDescriptor } from "../../feature/descriptor/index.js";

/**
 * `goal.mark`: a person or the Session's parent marks one definition-of-done
 * line of a Session's goal done, with its evidence. Its request is
 * `goalMarkParametersSchema` and its result `goalMarkResultSchema`, both in
 * the goal contract.
 */
export const GOAL_MARK_OPERATION = {
  method: "goal.mark",
  nodeHandler: "goal",
  policy: {
    confirmation: "none",
    effectClass: "native-idempotent",
    idempotency: "command-id",
    ownReceipt: true,
    receipt: "required",
    releaseQualified: false,
    revisionGuard: true,
    risk: "reversible",
  },
  primitives: ["receipt"],
  projections: {
    agent: {
      access: "human-only",
      reason:
        "A person or the Session's parent marks a definition-of-done line done, never the Session alone.",
    },
    cli: true,
    coordinator: false,
    desktop: false,
    mobile: false,
    paired: true,
    session: {
      description:
        "Mark one definition-of-done line of a child's goal done: sessionId, line, evidence (a reference such as a commit, a pull request or a test run), expectedRevision and a unique commandId. Only you or a person marks a line; the child never does.",
      group: "goals",
      reach: "children",
    },
    voice: false,
  },
  sdk: { client: "local-node", operation: "markGoal" },
} as const satisfies MaiaFeatureOperationDescriptor;
