import {
  type NodeSnapshotCreateParameters,
  nodeSnapshotCreateParametersSchema,
  type NodeSnapshotCreateResult,
  type NodeSnapshotRestoreConfirmParameters,
  nodeSnapshotRestoreConfirmParametersSchema,
  type NodeSnapshotRestoreConfirmResult,
  type NodeSnapshotRestorePreviewParameters,
  nodeSnapshotRestorePreviewParametersSchema,
  type NodeSnapshotRestorePreviewResult,
} from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

/** A snapshot of this Node's store, the preview of its restore and its confirmation. */
export const makeNodeSnapshotClient = (node: CliNodeOperations) => ({
  confirmNodeSnapshotRestore: (
    input: NodeSnapshotRestoreConfirmParameters,
  ): CliNodeEffect<NodeSnapshotRestoreConfirmResult> =>
    node.runValidatedNodeOperation(
      input,
      nodeSnapshotRestoreConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmNodeSnapshotRestore(parameters, options),
    ),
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
