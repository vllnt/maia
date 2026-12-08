import {
  type NodeSnapshotCreateParameters,
  nodeSnapshotCreateParametersSchema,
  type NodeSnapshotCreateResult,
  type NodeSnapshotRestorePreviewParameters,
  nodeSnapshotRestorePreviewParametersSchema,
  type NodeSnapshotRestorePreviewResult,
} from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

/** A snapshot of this Node's store and the preview of its restore. */
export const makeNodeSnapshotClient = (node: CliNodeOperations) => ({
  createNodeSnapshot: (
    input: NodeSnapshotCreateParameters,
  ): CliNodeEffect<NodeSnapshotCreateResult> =>
    node.runValidatedNodeOperation(
      input,
      nodeSnapshotCreateParametersSchema,
      (client, parameters, options) =>
        client.createNodeSnapshot(parameters, options),
    ),
  previewNodeSnapshotRestore: (
    input: NodeSnapshotRestorePreviewParameters,
  ): CliNodeEffect<NodeSnapshotRestorePreviewResult> =>
    node.runValidatedNodeOperation(
      input,
      nodeSnapshotRestorePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewNodeSnapshotRestore(parameters, options),
    ),
});

export type NodeSnapshotCliDependencies = ReturnType<
  typeof makeNodeSnapshotClient
>;
