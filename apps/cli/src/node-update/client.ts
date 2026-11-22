import {
  type NodeUpdatePauseParameters,
  nodeUpdatePauseParametersSchema,
  type NodeUpdatePauseResult,
  type NodeUpdateResumeParameters,
  nodeUpdateResumeParametersSchema,
  type NodeUpdateResumeResult,
  type NodeUpdateRollbackConfirmParameters,
  nodeUpdateRollbackConfirmParametersSchema,
  type NodeUpdateRollbackConfirmResult,
  type NodeUpdateRollbackPreviewParameters,
  nodeUpdateRollbackPreviewParametersSchema,
  type NodeUpdateRollbackPreviewResult,
  type NodeUpdateShowResult,
} from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

/** A rollback a person previews, then confirms; the confirmation carries its command ID. */
const rollbackOperations = (node: CliNodeOperations) => ({
  confirmNodeUpdateRollback: (
    input: NodeUpdateRollbackConfirmParameters,
  ): CliNodeEffect<NodeUpdateRollbackConfirmResult> =>
    node.runValidatedNodeOperation(
      input,
      nodeUpdateRollbackConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmNodeUpdateRollback(parameters, options),
      { commandId: input.commandId },
    ),
  previewNodeUpdateRollback: (
    input: NodeUpdateRollbackPreviewParameters,
  ): CliNodeEffect<NodeUpdateRollbackPreviewResult> =>
    node.runValidatedNodeOperation(
      input,
      nodeUpdateRollbackPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewNodeUpdateRollback(parameters, options),
    ),
});

/** The updater's pause: a read, a pause and a resume, each change with its command ID. */
const pauseOperations = (node: CliNodeOperations) => ({
  pauseNodeUpdate: (
    input: NodeUpdatePauseParameters,
  ): CliNodeEffect<NodeUpdatePauseResult> =>
    node.runValidatedNodeOperation(
      input,
      nodeUpdatePauseParametersSchema,
      (client, parameters, options) =>
        client.pauseNodeUpdate(parameters, options),
      { commandId: input.commandId },
    ),
  resumeNodeUpdate: (
    input: NodeUpdateResumeParameters,
  ): CliNodeEffect<NodeUpdateResumeResult> =>
    node.runValidatedNodeOperation(
      input,
      nodeUpdateResumeParametersSchema,
      (client, parameters, options) =>
        client.resumeNodeUpdate(parameters, options),
      { commandId: input.commandId },
    ),
  showNodeUpdate: (): CliNodeEffect<NodeUpdateShowResult> =>
    node.runNodeClientOperation((client, options) =>
      client.showNodeUpdate(options),
    ),
});

/**
 * The updater on the Node's machine. Each change carries its command ID, so
 * an unknown outcome names what to reconcile.
 */
export const makeNodeUpdateClient = (node: CliNodeOperations) => ({
  ...pauseOperations(node),
  ...rollbackOperations(node),
});

export type NodeUpdateCliDependencies = ReturnType<typeof makeNodeUpdateClient>;
