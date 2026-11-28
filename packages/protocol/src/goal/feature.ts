import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

const PARENT_OR_PERSON = {
  access: "human-only",
  reason:
    "A person or the Session's parent changes a Session's goal; the Session never changes its own.",
} as const;

/** A pause stops a Session's agents, so a person confirms it; an agent never pauses or lifts it (D-364). */
const PAUSE_BY_PERSON = {
  access: "human-only",
  reason:
    "A person pauses a Session's goal and its agents; an agent never confirms a pause.",
} as const;

/**
 * A Session's goal (GOAL-1, X2b): the text, numbered definition of done,
 * state and budget a person or the Session's parent sets for one Session. The
 * Node keeps it in its database and hands it to the executor when an
 * activation starts and whenever it changes. A Session never changes its own
 * goal: an orchestrator's credential reaches the goals of its own children
 * alone (D-334), and no Agent definition requests these operations.
 *
 * Each change is reversible (`goal clear`, then `goal set`), so it takes one
 * step with a command ID and a receipt, not a confirmation. Every change but
 * a set names the revision it replaces.
 */
export const GOAL_FEATURE_OPERATIONS = [
  {
    method: "goal.set",
    nodeHandler: "goal",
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
      agent: PARENT_OR_PERSON,
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "setGoal" },
  },
  {
    method: "goal.show",
    nodeHandler: "goal",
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
        access: "human-only",
        reason:
          "A person or the Session's parent reads a Session's goal; the Session receives it on its turns.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showGoal" },
  },
  {
    method: "goal.update",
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
      agent: PARENT_OR_PERSON,
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "updateGoal" },
  },
  {
    method: "goal.clear",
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
      agent: PARENT_OR_PERSON,
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "clearGoal" },
  },
  {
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
      voice: false,
    },
    sdk: { client: "local-node", operation: "markGoal" },
  },
  {
    method: "goal.transition",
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
      agent: PARENT_OR_PERSON,
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "transitionGoal" },
  },
  {
    method: "session.pause.preview",
    nodeHandler: "goal",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["preview"],
    projections: {
      agent: PAUSE_BY_PERSON,
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
  {
    method: "session.pause.confirm",
    nodeHandler: "goal",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "native-reconcilable",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "receipt"],
    projections: {
      agent: PAUSE_BY_PERSON,
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const GOAL_FEATURE: MaiaOperationsFeature<
  "goal",
  typeof GOAL_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "goal",
  operations: GOAL_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/goal/v1",
});
