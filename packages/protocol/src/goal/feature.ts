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
      session: {
        description:
          "Set a child Session's goal: sessionId, text (a prompt the child works toward), optional dod (definition-of-done lines; the child runs a line's run to prove it), optional budget {unit: turns, limit} and a unique commandId. Refused while the child has a goal; update it instead. A running turn gets it as a steer.",
        group: "goals",
        reach: "children",
      },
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
      session: {
        description:
          "Show a child Session's goal: its text, version, state, budget and numbered definition-of-done lines with the evidence that marked each one done. history adds its newest versions, current first.",
        group: "goals",
        reach: "children",
        readOnly: true,
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "showGoal" },
  },
  {
    method: "goal.list",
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
        access: "unsupported",
        reason:
          "Agent definitions may not request goal.list yet; Sessions reach it as a Session tool.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      session: {
        description:
          "List the goals of your Project you may read: your own and, for an orchestrator, its children's. Each row has the sessionId, state, the start of the text, version, revision, budget and dod {done, total}. projectId is your Project; optional state and limit.",
        group: "goals",
        readOnly: true,
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "listGoals" },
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
      session: {
        description:
          "Make a new version of a child Session's goal at expectedRevision (from goal_show) with a unique commandId: a new text, dod or both. A line whose text and run stay keeps its mark; state and budget stay. A running turn gets it as a steer.",
        group: "goals",
        reach: "children",
      },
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
      session: {
        description:
          "Clear a child Session's goal at expectedRevision with a unique commandId.",
        group: "goals",
        reach: "children",
      },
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
      session: {
        description:
          "Mark one definition-of-done line of a child's goal done: sessionId, line, evidence (a reference such as a commit, a pull request or a test run), expectedRevision and a unique commandId. Only you or a person marks a line; the child never does.",
        group: "goals",
        reach: "children",
      },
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
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      session: {
        description:
          "Move a child's goal to active, paused, blocked, done, failed or cancelled at expectedRevision with a unique commandId. done needs every line marked; budget is the Node's alone.",
        group: "goals",
        reach: "children",
      },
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
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewSessionPause" },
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
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmSessionPause" },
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
