import type {
  NodeSnapshotCreateParameters,
  NodeSnapshotCreateResult,
  NodeSnapshotRestorePreviewParameters,
  NodeSnapshotRestorePreviewResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type NodeSnapshotClient = {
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
