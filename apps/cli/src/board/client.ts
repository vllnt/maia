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
  type BoardTaskFailParameters,
  boardTaskFailParametersSchema,
  type BoardTaskFailResult,
  type BoardTaskListParameters,
  boardTaskListParametersSchema,
  type BoardTaskListResult,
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
  type BoardThreadShowParameters,
  boardThreadShowParametersSchema,
  type BoardThreadShowResult,
} from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

/** The board operations a leaf calls, each one SDK operation. */
export type BoardCliDependencies = {
  readonly cancelBoardTask: (
    input: BoardTaskCancelParameters,
  ) => CliNodeEffect<BoardTaskCancelResult>;
  readonly claimBoardTask: (
    input: BoardTaskClaimParameters,
  ) => CliNodeEffect<BoardTaskClaimResult>;
  readonly completeBoardTask: (
    input: BoardTaskCompleteParameters,
  ) => CliNodeEffect<BoardTaskCompleteResult>;
  readonly createBoardTask: (
    input: BoardTaskCreateParameters,
  ) => CliNodeEffect<BoardTaskCreateResult>;
  readonly failBoardTask: (
    input: BoardTaskFailParameters,
  ) => CliNodeEffect<BoardTaskFailResult>;
  readonly listBoardTasks: (
    input: BoardTaskListParameters,
  ) => CliNodeEffect<BoardTaskListResult>;
  readonly postBoardMessage: (
    input: BoardMessagePostParameters,
  ) => CliNodeEffect<BoardMessagePostResult>;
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
  readonly replyToBoardMessage: (
    input: BoardMessageReplyParameters,
  ) => CliNodeEffect<BoardMessageReplyResult>;
  readonly showBoardTask: (
    input: BoardTaskShowParameters,
  ) => CliNodeEffect<BoardTaskShowResult>;
  readonly showBoardThread: (
    input: BoardThreadShowParameters,
  ) => CliNodeEffect<BoardThreadShowResult>;
};

/** Task changes carry their command id, so an unknown outcome names what to reconcile. */
/** A task posted or claimed. */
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
