import type {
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
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

/** Board tasks with claim and lease (BRD-1b): one method per `board.task.*` operation. */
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
  readonly showBoardTask: (
    parameters: BoardTaskShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskShowResult>;
};
