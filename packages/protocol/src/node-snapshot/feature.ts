import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/**
 * A snapshot of this Node's durable state (REC-1a): one file a person writes
 * to a path on the Node's machine and later restores onto a fresh Node.
 *
 * Creating one reads the database through SQLite's online backup while the
 * Node runs, checks the copy's integrity and writes a file that did not
 * exist: the Node refuses a path that exists.
 * It changes no Node state, so it records no receipt; removing the file undoes
 * it. The restore preview reads a file, checks its digest and schema version
 * and names what a restore would replace. It writes nothing.
 *
 * Both name files on the Node's disk and reach the whole store, so the
 * profile's operator alone calls them: no paired client, coordinator or Agent.
 *
 * The restore confirmation (REC-1b) repeats the preview's proof, refuses while
 * a Session on this Node is live and stages a checked copy of the snapshot;
 * the Node swaps it in at its next start and records the receipt in the
 * restored database. A retry with the same command replays the receipt.
 */
export const NODE_SNAPSHOT_FEATURE_OPERATIONS = [
  {
    method: "node.snapshot.create",
    nodeHandler: "nodeSnapshot",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "reversible",
    },
    primitives: ["read"],
    projections: {
      agent: {
        access: "human-only",
        reason: "A person takes a snapshot of the whole Node store.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "createNodeSnapshot" },
  },
  {
    method: "node.snapshot.restore.preview",
    nodeHandler: "nodeSnapshot",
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
    primitives: ["preview"],
    projections: {
      agent: {
        access: "human-only",
        reason: "A person reviews a Node restore before running it.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "previewNodeSnapshotRestore" },
  },
  {
    method: "node.snapshot.restore.confirm",
    nodeHandler: "nodeSnapshot",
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
        reason: "Only a person replaces a Node's store with a snapshot.",
      },
      cli: true,
      coordinator: false,
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "confirmNodeSnapshotRestore" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const NODE_SNAPSHOT_FEATURE: MaiaOperationsFeature<
  "node-snapshot",
  typeof NODE_SNAPSHOT_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "node-snapshot",
  operations: NODE_SNAPSHOT_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/node-snapshot/v1",
});
