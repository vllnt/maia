import type {
  BoardMessagePostParameters,
  BoardMessagePostResult,
  BoardMessageReplyParameters,
  BoardMessageReplyResult,
  BoardPathReadParameters,
  BoardPathReadResult,
  BoardTaskCancelParameters,
  BoardTaskCancelResult,
  BoardTaskClaimParameters,
  BoardTaskClaimResult,
  BoardTaskCompleteParameters,
  BoardTaskCompleteResult,
  BoardTaskCreateParameters,
  BoardTaskCreateResult,
  BoardTaskFailParameters,
  BoardTaskFailResult,
  BoardTaskListParameters,
  BoardTaskListResult,
  BoardTaskReleaseParameters,
  BoardTaskReleaseResult,
  BoardTaskRenewParameters,
  BoardTaskRenewResult,
  BoardTaskReopenParameters,
  BoardTaskReopenResult,
  BoardTaskShowParameters,
  BoardTaskShowResult,
  BoardThreadShowParameters,
  BoardThreadShowResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

/**
 * The agent work board: one method per `board.task.*` operation (BRD-1b, with
 * claim and lease) and per message operation (BRD-1m).
 */
export type BoardClient = {
  readonly cancelBoardTask: (
    parameters: BoardTaskCancelParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskCancelResult>;
  readonly claimBoardTask: (
    parameters: BoardTaskClaimParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskClaimResult>;
  readonly completeBoardTask: (
    parameters: BoardTaskCompleteParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskCompleteResult>;
  readonly createBoardTask: (
    parameters: BoardTaskCreateParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskCreateResult>;
  readonly failBoardTask: (
    parameters: BoardTaskFailParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskFailResult>;
  readonly listBoardTasks: (
    parameters: BoardTaskListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskListResult>;
  readonly postBoardMessage: (
    parameters: BoardMessagePostParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardMessagePostResult>;
  readonly readBoardPath: (
    parameters: BoardPathReadParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardPathReadResult>;
  readonly releaseBoardTask: (
    parameters: BoardTaskReleaseParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskReleaseResult>;
  readonly renewBoardTask: (
    parameters: BoardTaskRenewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskRenewResult>;
  readonly reopenBoardTask: (
    parameters: BoardTaskReopenParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskReopenResult>;
  readonly replyToBoardMessage: (
    parameters: BoardMessageReplyParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardMessageReplyResult>;
  readonly showBoardTask: (
    parameters: BoardTaskShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskShowResult>;
  readonly showBoardThread: (
    parameters: BoardThreadShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardThreadShowResult>;
};
