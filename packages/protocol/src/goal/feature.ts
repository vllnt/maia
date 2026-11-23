import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * A Session's goal (GOAL-1): the text a person sets for one Session. The Node
 * keeps it in its database and hands it to the executor when an activation
 * starts and whenever it changes. A person sets, updates and clears it; an
 * agent never changes its own goal, so every operation needs a person.
 *
 * Each change is reversible (`goal update`, `goal clear`), so it takes one step
 * with a command ID and a receipt, not a confirmation. An update and a clear
 * name the revision they replace.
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
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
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
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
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
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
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
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "clearGoal" },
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
