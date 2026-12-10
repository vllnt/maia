import type {
  BoardMessagePostParameters,
  BoardMessagePostResult,
  BoardMessageReplyParameters,
  BoardMessageReplyResult,
  BoardPathReadParameters,
  BoardPathReadResult,
  BoardTaskAssignParameters,
  BoardTaskAssignResult,
  BoardTaskCancelParameters,
  BoardTaskCancelResult,
  BoardTaskClaimParameters,
  BoardTaskClaimResult,
  BoardTaskCompleteParameters,
  BoardTaskCompleteResult,
  BoardTaskCreateParameters,
  BoardTaskCreateResult,
  BoardTaskDelegateConfirmParameters,
  BoardTaskDelegateConfirmResult,
  BoardTaskDelegatePreviewParameters,
  BoardTaskDelegatePreviewResult,
  BoardTaskFailParameters,
  BoardTaskFailResult,
  BoardTaskListParameters,
  BoardTaskListResult,
  BoardTaskNeedsReplaceParameters,
  BoardTaskNeedsReplaceResult,
  BoardTaskPlanParameters,
  BoardTaskPlanResult,
  BoardTaskPromoteParameters,
  BoardTaskPromoteResult,
  BoardTaskReleaseParameters,
  BoardTaskReleaseResult,
  BoardTaskRenewParameters,
  BoardTaskRenewResult,
  BoardTaskReopenParameters,
  BoardTaskReopenResult,
  BoardTaskShowParameters,
  BoardTaskShowResult,
  BoardTaskUpdateParameters,
  BoardTaskUpdateResult,
  BoardThreadShowParameters,
  BoardThreadShowResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

/**
 * The agent work board: one method per `board.task.*` operation (BRD-1b, with
 * claim and lease; BRD-1c, needs and plans; BRD-1n, the owner's assign,
 * promote and needs replacement) and per message operation (BRD-1m).
 */
export type BoardClient = {
  readonly assignBoardTask: (
    parameters: BoardTaskAssignParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskAssignResult>;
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
  /** Hands a task to a new Session from the preview a person confirms (TASK-FLOW-1). */
  readonly confirmDelegateBoardTask: (
    parameters: BoardTaskDelegateConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskDelegateConfirmResult>;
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
  readonly planBoardTasks: (
    parameters: BoardTaskPlanParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskPlanResult>;
  readonly postBoardMessage: (
    parameters: BoardMessagePostParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardMessagePostResult>;
  /** Previews a delegation: the Session and goal a confirmation would start, with its proof. */
  readonly previewDelegateBoardTask: (
    parameters: BoardTaskDelegatePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskDelegatePreviewResult>;
  readonly promoteBoardThread: (
    parameters: BoardTaskPromoteParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskPromoteResult>;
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
  readonly replaceBoardTaskNeeds: (
    parameters: BoardTaskNeedsReplaceParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskNeedsReplaceResult>;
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
  readonly updateBoardTask: (
    parameters: BoardTaskUpdateParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<BoardTaskUpdateResult>;
};
