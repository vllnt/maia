import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** An Agent definition may not request triggers; a Session arms and cancels its own with its Maia tools. */
const NO_AGENT_REQUEST = {
  access: "unsupported",
  reason:
    "Agent definitions may not request triggers yet; a Session arms and cancels its own with its Maia tools.",
} as const;

/**
 * Session triggers (SESSION-TRIGGERS): a Session waits on named events, and
 * the Node records each event that matches as a fire for it. A trigger is
 * runtime state the Node owns for one Session; it never starts a Session.
 * The sources are the static registry in `sources.ts`. A trigger and its
 * cancel undo each other, so each change takes one step with a command ID
 * and a receipt.
 */
export const TRIGGER_FEATURE_OPERATIONS = [
  {
    method: "trigger.create",
    nodeHandler: "trigger",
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
    primitives: ["receipt", "schedule"],
    projections: {
      agent: NO_AGENT_REQUEST,
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      session: {
        description:
          "Arm a trigger that wakes your Session (sessionId): source session with target.sessionId (another Session of your Project) and topics; source time with at (UTC) or everyMinutes; or source pull_request with target.linkId (a pull request link of your Project) and topics, or until merged for every topic until it merges. delivery: queue (default) or steer. Reuse a commandId to retry.",
        destructive: false,
        group: "triggers",
        readOnly: false,
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "createTrigger" },
  },
  {
    method: "trigger.list",
    nodeHandler: "trigger",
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
      agent: NO_AGENT_REQUEST,
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      session: {
        description:
          "Your Session's triggers, newest first; with projectId, your Project's.",
        group: "triggers",
        readOnly: true,
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "listTriggers" },
  },
  {
    method: "trigger.show",
    nodeHandler: "trigger",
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
      agent: NO_AGENT_REQUEST,
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      session: {
        description: "One trigger on your Session with its newest fires.",
        group: "triggers",
        readOnly: true,
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "showTrigger" },
  },
  {
    method: "trigger.cancel",
    nodeHandler: "trigger",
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
      agent: NO_AGENT_REQUEST,
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      session: {
        description: "Cancel triggers you armed. Reuse a commandId to retry.",
        destructive: false,
        group: "triggers",
        readOnly: false,
      },
      voice: false,
    },
    sdk: { client: "local-node", operation: "cancelTriggers" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const TRIGGER_FEATURE: MaiaOperationsFeature<
  "trigger",
  typeof TRIGGER_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "trigger",
  operations: TRIGGER_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/trigger/v1",
});
