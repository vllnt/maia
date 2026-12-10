import {
  type BoardMessagePostParameters,
  boardMessagePostParametersSchema,
  type BoardMessagePostResult,
  type BoardMessageReplyParameters,
  boardMessageReplyParametersSchema,
  type BoardMessageReplyResult,
  type BoardPathReadParameters,
  boardPathReadParametersSchema,
  type BoardPathReadResult,
  type BoardTaskAssignParameters,
  boardTaskAssignParametersSchema,
  type BoardTaskAssignResult,
  type BoardTaskCancelParameters,
  boardTaskCancelParametersSchema,
  type BoardTaskCancelResult,
  type BoardTaskClaimParameters,
  boardTaskClaimParametersSchema,
  type BoardTaskClaimResult,
  type BoardTaskCompleteParameters,
  boardTaskCompleteParametersSchema,
  type BoardTaskCompleteResult,
  type BoardTaskCreateParameters,
  boardTaskCreateParametersSchema,
  type BoardTaskCreateResult,
  type BoardTaskDelegateConfirmParameters,
  boardTaskDelegateConfirmParametersSchema,
  type BoardTaskDelegateConfirmResult,
  type BoardTaskDelegatePreviewParameters,
  boardTaskDelegatePreviewParametersSchema,
  type BoardTaskDelegatePreviewResult,
  type BoardTaskFailParameters,
  boardTaskFailParametersSchema,
  type BoardTaskFailResult,
  type BoardTaskListParameters,
  boardTaskListParametersSchema,
  type BoardTaskListResult,
  type BoardTaskNeedsReplaceParameters,
  boardTaskNeedsReplaceParametersSchema,
  type BoardTaskNeedsReplaceResult,
  type BoardTaskPlanParameters,
  boardTaskPlanParametersSchema,
  type BoardTaskPlanResult,
  type BoardTaskPromoteParameters,
  boardTaskPromoteParametersSchema,
  type BoardTaskPromoteResult,
  type BoardTaskReleaseParameters,
  boardTaskReleaseParametersSchema,
  type BoardTaskReleaseResult,
  type BoardTaskRenewParameters,
  boardTaskRenewParametersSchema,
  type BoardTaskRenewResult,
  type BoardTaskReopenParameters,
  boardTaskReopenParametersSchema,
  type BoardTaskReopenResult,
  type BoardTaskShowParameters,
  boardTaskShowParametersSchema,
  type BoardTaskShowResult,
  type BoardTaskUpdateParameters,
  boardTaskUpdateParametersSchema,
  type BoardTaskUpdateResult,
  type BoardThreadShowParameters,
  boardThreadShowParametersSchema,
  type BoardThreadShowResult,
} from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

/** A plan as the CLI read it: the protocol schema checks its tasks before the request leaves. */
export type BoardPlanInput = Omit<BoardTaskPlanParameters, "tasks"> & {
  readonly tasks: readonly unknown[];
};

/** The board operations a leaf calls, each one SDK operation. */
export type BoardCliDependencies = {
  readonly assignBoardTask: (
    input: BoardTaskAssignParameters,
  ) => CliNodeEffect<BoardTaskAssignResult>;
  readonly cancelBoardTask: (
    input: BoardTaskCancelParameters,
  ) => CliNodeEffect<BoardTaskCancelResult>;
  readonly claimBoardTask: (
    input: BoardTaskClaimParameters,
  ) => CliNodeEffect<BoardTaskClaimResult>;
  readonly completeBoardTask: (
    input: BoardTaskCompleteParameters,
  ) => CliNodeEffect<BoardTaskCompleteResult>;
  readonly confirmDelegateBoardTask: (
    input: BoardTaskDelegateConfirmParameters,
  ) => CliNodeEffect<BoardTaskDelegateConfirmResult>;
  readonly createBoardTask: (
    input: BoardTaskCreateParameters,
  ) => CliNodeEffect<BoardTaskCreateResult>;
  readonly failBoardTask: (
    input: BoardTaskFailParameters,
  ) => CliNodeEffect<BoardTaskFailResult>;
  readonly listBoardTasks: (
    input: BoardTaskListParameters,
  ) => CliNodeEffect<BoardTaskListResult>;
  readonly planBoardTasks: (
    input: BoardPlanInput,
  ) => CliNodeEffect<BoardTaskPlanResult>;
  readonly postBoardMessage: (
    input: BoardMessagePostParameters,
  ) => CliNodeEffect<BoardMessagePostResult>;
  readonly previewDelegateBoardTask: (
    input: BoardTaskDelegatePreviewParameters,
  ) => CliNodeEffect<BoardTaskDelegatePreviewResult>;
  readonly promoteBoardThread: (
    input: BoardTaskPromoteParameters,
  ) => CliNodeEffect<BoardTaskPromoteResult>;
  readonly readBoardPath: (
    input: BoardPathReadParameters,
  ) => CliNodeEffect<BoardPathReadResult>;
  readonly releaseBoardTask: (
    input: BoardTaskReleaseParameters,
  ) => CliNodeEffect<BoardTaskReleaseResult>;
  readonly renewBoardTask: (
    input: BoardTaskRenewParameters,
  ) => CliNodeEffect<BoardTaskRenewResult>;
  readonly reopenBoardTask: (
    input: BoardTaskReopenParameters,
  ) => CliNodeEffect<BoardTaskReopenResult>;
  readonly replaceBoardTaskNeeds: (
    input: BoardTaskNeedsReplaceParameters,
  ) => CliNodeEffect<BoardTaskNeedsReplaceResult>;
  readonly replyToBoardMessage: (
    input: BoardMessageReplyParameters,
  ) => CliNodeEffect<BoardMessageReplyResult>;
  readonly showBoardTask: (
    input: BoardTaskShowParameters,
  ) => CliNodeEffect<BoardTaskShowResult>;
  readonly showBoardThread: (
    input: BoardThreadShowParameters,
  ) => CliNodeEffect<BoardThreadShowResult>;
  readonly updateBoardTask: (
    input: BoardTaskUpdateParameters,
  ) => CliNodeEffect<BoardTaskUpdateResult>;
};

/** Task changes carry their command id, so an unknown outcome names what to reconcile. */
/** A task posted, planned or claimed. */
const claimClient = (node: CliNodeOperations) => ({
  claimBoardTask: (input: BoardTaskClaimParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskClaimParametersSchema,
      (client, parameters, options) =>
        client.claimBoardTask(parameters, options),
      { commandId: input.commandId },
    ),
  createBoardTask: (input: BoardTaskCreateParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskCreateParametersSchema,
      (client, parameters, options) =>
        client.createBoardTask(parameters, options),
      { commandId: input.commandId },
    ),
  planBoardTasks: (input: BoardPlanInput) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskPlanParametersSchema,
      (client, parameters, options) =>
        client.planBoardTasks(parameters, options),
      { commandId: input.commandId },
    ),
});

/** A claim's holder settles or keeps it with its token. */
const heldClient = (node: CliNodeOperations) => ({
  completeBoardTask: (input: BoardTaskCompleteParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskCompleteParametersSchema,
      (client, parameters, options) =>
        client.completeBoardTask(parameters, options),
      { commandId: input.commandId },
    ),
  failBoardTask: (input: BoardTaskFailParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskFailParametersSchema,
      (client, parameters, options) =>
        client.failBoardTask(parameters, options),
      { commandId: input.commandId },
    ),
  releaseBoardTask: (input: BoardTaskReleaseParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskReleaseParametersSchema,
      (client, parameters, options) =>
        client.releaseBoardTask(parameters, options),
      { commandId: input.commandId },
    ),
});

/** A lease renewed, or a task cancelled or reopened. */
const lifecycleClient = (node: CliNodeOperations) => ({
  cancelBoardTask: (input: BoardTaskCancelParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskCancelParametersSchema,
      (client, parameters, options) =>
        client.cancelBoardTask(parameters, options),
      { commandId: input.commandId },
    ),
  renewBoardTask: (input: BoardTaskRenewParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskRenewParametersSchema,
      (client, parameters, options) =>
        client.renewBoardTask(parameters, options),
      { commandId: input.commandId },
    ),
  reopenBoardTask: (input: BoardTaskReopenParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskReopenParametersSchema,
      (client, parameters, options) =>
        client.reopenBoardTask(parameters, options),
      { commandId: input.commandId },
    ),
});

/** The owner's changes: a task assigned, a thread promoted, needs replaced. */
const manageClient = (node: CliNodeOperations) => ({
  assignBoardTask: (input: BoardTaskAssignParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskAssignParametersSchema,
      (client, parameters, options) =>
        client.assignBoardTask(parameters, options),
      { commandId: input.commandId },
    ),
  promoteBoardThread: (input: BoardTaskPromoteParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskPromoteParametersSchema,
      (client, parameters, options) =>
        client.promoteBoardThread(parameters, options),
      { commandId: input.commandId },
    ),
  replaceBoardTaskNeeds: (input: BoardTaskNeedsReplaceParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskNeedsReplaceParametersSchema,
      (client, parameters, options) =>
        client.replaceBoardTaskNeeds(parameters, options),
      { commandId: input.commandId },
    ),
});

/** A person's update of a task's content, priority or state. */
const updateClient = (node: CliNodeOperations) => ({
  updateBoardTask: (input: BoardTaskUpdateParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskUpdateParametersSchema,
      (client, parameters, options) =>
        client.updateBoardTask(parameters, options),
      { commandId: input.commandId },
    ),
});

/** A person's delegation of a task to a new Session: its preview and confirmation. */
const delegateClient = (node: CliNodeOperations) => ({
  confirmDelegateBoardTask: (input: BoardTaskDelegateConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskDelegateConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmDelegateBoardTask(parameters, options),
      { commandId: input.commandId },
    ),
  previewDelegateBoardTask: (input: BoardTaskDelegatePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskDelegatePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewDelegateBoardTask(parameters, options),
    ),
});

/** A message posted or replied to. */
const messageWriteClient = (node: CliNodeOperations) => ({
  postBoardMessage: (input: BoardMessagePostParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardMessagePostParametersSchema,
      (client, parameters, options) =>
        client.postBoardMessage(parameters, options),
      { commandId: input.commandId },
    ),
  replyToBoardMessage: (input: BoardMessageReplyParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardMessageReplyParametersSchema,
      (client, parameters, options) =>
        client.replyToBoardMessage(parameters, options),
      { commandId: input.commandId },
    ),
});

/** A path or a thread read. */
const messageReadClient = (node: CliNodeOperations) => ({
  readBoardPath: (input: BoardPathReadParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardPathReadParametersSchema,
      (client, parameters, options) =>
        client.readBoardPath(parameters, options),
    ),
  showBoardThread: (input: BoardThreadShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardThreadShowParametersSchema,
      (client, parameters, options) =>
        client.showBoardThread(parameters, options),
    ),
});

// Extends the invocation-owned CliNodeDiscovery Effect layer and SDK boundary.
export const makeBoardClient = (
  node: CliNodeOperations,
): BoardCliDependencies => ({
  ...claimClient(node),
  ...heldClient(node),
  ...lifecycleClient(node),
  ...manageClient(node),
  ...updateClient(node),
  ...delegateClient(node),
  ...messageReadClient(node),
  ...messageWriteClient(node),
  listBoardTasks: (input: BoardTaskListParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskListParametersSchema,
      (client, parameters, options) =>
        client.listBoardTasks(parameters, options),
    ),
  showBoardTask: (input: BoardTaskShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      boardTaskShowParametersSchema,
      (client, parameters, options) =>
        client.showBoardTask(parameters, options),
    ),
});
