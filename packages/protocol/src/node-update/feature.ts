import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * The updater that runs on this Node's machine (U1-CLI, D-266): a person
 * reads its state, pauses and resumes it, and rolls one Node it maintains
 * back to its last good release.
 *
 * Pause and resume write the flag the updater checks before every run. A
 * rollback previews, then confirms: the confirmation records the request and
 * its receipt on the Node, and the updater carries it out on its next run
 * through the same path as a crash-loop rollback, so the rolled-back version
 * is never installed again. A coordinator reads the state and pauses or
 * resumes; confirming a rollback stays with a person, so it has no tool.
 *
 * Installing the release the updater found follows the same two steps. The
 * confirmation records one request for that Node and release in the updater's
 * state and commits its receipt; the updater installs it on its next run, which
 * a path unit starts at once, when the channel still names that release. The
 * Node installs nothing itself.
 *
 * The update policy is the one standing setting: `automatic` installs a new
 * release, `notify` and `manual` leave it for a person (they differ in what a
 * client shows). A check reads what the last updater run found beside
 * the policy and the pause, and calls no network. Setting the policy writes a
 * file the updater reads on its next run and commits a receipt on the policy's
 * own stream. The check and the policy have no coordinator tool: the tool list
 * every coordinator reads has a size budget, and a person or the command line
 * sets them.
 *
 * The status is the one read of whether an update can restart this Node now
 * (D-410): the Node computes it from its own Sessions with the rule the
 * updater applies, and adds what the updater waits for. The other results
 * gain no key for it, because a page loaded before an update decodes them
 * strictly. It has no coordinator tool for the same size budget.
 */
export const NODE_UPDATE_FEATURE_OPERATIONS = [
  {
    method: "node.update.show",
    nodeHandler: "nodeUpdate",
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
        reason: "Agent definitions may not request the updater state yet.",
      },
      cli: true,
      coordinator: {
        description:
          "Show the updater on this Node's machine: whether updates are paused and why, and for each Node it maintains the version it last saw, the version a rollback took out, an install under way, an open repair that holds updates and a rollback that waits for the next run.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showNodeUpdate" },
  },
  {
    method: "node.update.check",
    nodeHandler: "nodeUpdate",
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
        reason: "Agent definitions may not request the update check yet.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "checkNodeUpdate" },
  },
  {
    method: "node.update.status",
    nodeHandler: "nodeUpdate",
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
        reason: "Agent definitions may not request the update status yet.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showNodeUpdateStatus" },
  },
  {
    method: "node.update.policy.get",
    nodeHandler: "nodeUpdate",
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
        reason: "Agent definitions may not request the update policy yet.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "getNodeUpdatePolicy" },
  },
  {
    method: "node.update.policy.set",
    nodeHandler: "nodeUpdate",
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
        access: "unsupported",
        reason: "Agent definitions may not set the update policy yet.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "setNodeUpdatePolicy" },
  },
  {
    method: "node.update.pause",
    nodeHandler: "nodeUpdate",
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
        reason: "Agent definitions may not pause the updater yet.",
      },
      cli: true,
      coordinator: {
        description:
          "Pause the updater on this Node's machine: no update starts until node_update_resume. An update already installing finishes or rolls back. Give a reason; it shows in node_update_show. Pausing is a reversible hold; rolling a Node back is a person's decision and has no tool.",
        destructive: false,
        readOnly: false,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "pauseNodeUpdate" },
  },
  {
    method: "node.update.resume",
    nodeHandler: "nodeUpdate",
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
        reason: "Agent definitions may not resume the updater yet.",
      },
      cli: true,
      coordinator: {
        description:
          "Let the updater on this Node's machine run again; the next run may install the newest release.",
        destructive: false,
        readOnly: false,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "resumeNodeUpdate" },
  },
  {
    method: "node.update.rollback.preview",
    nodeHandler: "nodeUpdate",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "command-id",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["preview"],
    projections: {
      agent: {
        access: "human-only",
        reason: "A person reviews a Node rollback before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewNodeUpdateRollback" },
  },
  {
    method: "node.update.rollback.confirm",
    nodeHandler: "nodeUpdate",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "external-uncertain",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason: "Only a person confirms a Node rollback.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmNodeUpdateRollback" },
  },
  {
    method: "node.update.apply.preview",
    nodeHandler: "nodeUpdate",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "command-id",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["preview"],
    projections: {
      agent: {
        access: "human-only",
        reason: "A person reviews a Node update before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewNodeUpdateApply" },
  },
  {
    method: "node.update.apply.confirm",
    nodeHandler: "nodeUpdate",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "external-uncertain",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason: "Only a person confirms a Node update.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmNodeUpdateApply" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const NODE_UPDATE_FEATURE: MaiaOperationsFeature<
  "node-update",
  typeof NODE_UPDATE_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "node-update",
  operations: NODE_UPDATE_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/node-update/v1",
});
