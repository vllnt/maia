import {
  type NodeUpdateApplyConfirmParameters,
  nodeUpdateApplyConfirmParametersSchema,
  type NodeUpdateApplyConfirmResult,
  type NodeUpdateApplyPreviewParameters,
  nodeUpdateApplyPreviewParametersSchema,
  type NodeUpdateApplyPreviewResult,
  type NodeUpdateCheckResult,
  type NodeUpdatePauseParameters,
  nodeUpdatePauseParametersSchema,
  type NodeUpdatePauseResult,
  type NodeUpdatePolicyGetResult,
  type NodeUpdatePolicySetParameters,
  nodeUpdatePolicySetParametersSchema,
  type NodeUpdatePolicySetResult,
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
  type NodeUpdateStatusResult,
} from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

/** An update a person previews, then confirms; the confirmation carries its command ID. */
const applyOperations = (node: CliNodeOperations) => ({
  confirmNodeUpdateApply: (
    input: NodeUpdateApplyConfirmParameters,
  ): CliNodeEffect<NodeUpdateApplyConfirmResult> =>
    node.runValidatedNodeOperation(
      input,
      nodeUpdateApplyConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmNodeUpdateApply(parameters, options),
      { commandId: input.commandId },
    ),
  previewNodeUpdateApply: (
    input: NodeUpdateApplyPreviewParameters,
  ): CliNodeEffect<NodeUpdateApplyPreviewResult> =>
    node.runValidatedNodeOperation(
      input,
      nodeUpdateApplyPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewNodeUpdateApply(parameters, options),
    ),
});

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

/** What the updater found, whether the Node is idle enough for it and what the updater may do about it: three reads and one change, which carries its command ID and the policy revision it read. */
const policyOperations = (node: CliNodeOperations) => ({
  checkNodeUpdate: (): CliNodeEffect<NodeUpdateCheckResult> =>
    node.runNodeClientOperation((client, options) =>
      client.checkNodeUpdate(options),
    ),
  getNodeUpdatePolicy: (): CliNodeEffect<NodeUpdatePolicyGetResult> =>
    node.runNodeClientOperation((client, options) =>
      client.getNodeUpdatePolicy(options),
    ),
  setNodeUpdatePolicy: (
    input: NodeUpdatePolicySetParameters,
  ): CliNodeEffect<NodeUpdatePolicySetResult> =>
    node.runValidatedNodeOperation(
      input,
      nodeUpdatePolicySetParametersSchema,
      (client, parameters, options) =>
        client.setNodeUpdatePolicy(parameters, options),
      { commandId: input.commandId },
    ),
  showNodeUpdateStatus: (): CliNodeEffect<NodeUpdateStatusResult> =>
    node.runNodeClientOperation((client, options) =>
      client.showNodeUpdateStatus(options),
    ),
});

/**
 * The updater on the Node's machine. Each change carries its command ID, so
 * an unknown outcome names what to reconcile.
 */
export const makeNodeUpdateClient = (node: CliNodeOperations) => ({
  ...applyOperations(node),
  ...pauseOperations(node),
  ...policyOperations(node),
  ...rollbackOperations(node),
});

export type NodeUpdateCliDependencies = ReturnType<typeof makeNodeUpdateClient>;
