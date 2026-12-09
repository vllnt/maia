import type {
  NodeSnapshotCreateParameters,
  NodeSnapshotCreateResult,
  NodeSnapshotRestoreConfirmParameters,
  NodeSnapshotRestoreConfirmResult,
  NodeSnapshotRestorePreviewParameters,
  NodeSnapshotRestorePreviewResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type NodeSnapshotClient = {
  /**
   * Repeat a restore preview's confirmation: the Node checks the file again
   * and stages it, and swaps it in at its next start. Refused while a Session
   * on the Node is live.
   */
  readonly confirmNodeSnapshotRestore: (
    parameters: NodeSnapshotRestoreConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<NodeSnapshotRestoreConfirmResult>;
  /** Write a snapshot of the Node's durable state to a new file on the Node's machine. */
  readonly createNodeSnapshot: (
    parameters: NodeSnapshotCreateParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<NodeSnapshotCreateResult>;
  /** Check a snapshot file's digest and schema and name what a restore would replace; writes nothing. */
  readonly previewNodeSnapshotRestore: (
    parameters: NodeSnapshotRestorePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<NodeSnapshotRestorePreviewResult>;
};
