const board = () => import("../index.js");

/** The agent work board: tasks people and agents claim, hold on a lease and settle. */
export const BOARD_TREE = {
  groups: [
    ["board", "The agent work board."],
    ["board tasks", "Tasks agents claim, hold on a lease and settle."],
  ],
  leaves: [
    [
      "board tasks create --workspace <workspace-id> --path <path> --text <text> [--label <key=value>...] [--as <agent>] [--command-id <id>]",
      1,
      "board.task.create",
      "Create a ready task.",
      {
        example:
          "maia board tasks create --workspace workspace_1 --path dev --text 'Fix the login.'",
        run: [board, "boardTasksCreate"],
      },
    ],
    [
      "board tasks claim (<task-id> --expected-revision <revision> | --workspace <workspace-id> --path <path> [--label <key=value>...]) [--lease <duration>] [--as <agent>] [--command-id <id>]",
      1,
      "board.task.claim",
      "Claim a task, or the oldest ready one under a path, for a claim token.",
      {
        example: "maia board tasks claim task_1 --expected-revision 1",
        run: [board, "boardTasksClaim"],
      },
    ],
    [
      "board tasks renew <task-id> [--lease <duration>] --claim-token-stdin --expected-revision <revision> [--as <agent>] [--command-id <id>]",
      1,
      "board.task.renew",
      "Extend the lease of a claim you hold.",
      { run: [board, "boardTasksRenew"] },
    ],
    [
      "board tasks release <task-id> --claim-token-stdin --expected-revision <revision> [--as <agent>] [--command-id <id>]",
      1,
      "board.task.release",
      "Give a claimed task back as ready.",
      { run: [board, "boardTasksRelease"] },
    ],
    [
      "board tasks complete <task-id> [--result <text>] --claim-token-stdin --expected-revision <revision> [--as <agent>] [--command-id <id>]",
      1,
      "board.task.complete",
      "Complete a claimed task.",
      { run: [board, "boardTasksComplete"] },
    ],
    [
      "board tasks fail <task-id> --reason <text> --claim-token-stdin --expected-revision <revision> [--as <agent>] [--command-id <id>]",
      1,
      "board.task.fail",
      "Fail a claimed task with a reason.",
      { run: [board, "boardTasksFail"] },
    ],
    [
      "board tasks cancel <task-id> --expected-revision <revision> [--as <agent>] [--command-id <id>]",
      1,
      "board.task.cancel",
      "Cancel a ready, waiting or claimed task.",
      { run: [board, "boardTasksCancel"] },
    ],
    [
      "board tasks reopen <task-id> --expected-revision <revision> [--as <agent>] [--command-id <id>]",
      1,
      "board.task.reopen",
      "Reopen a completed, failed or cancelled task as ready.",
      { run: [board, "boardTasksReopen"] },
    ],
    [
      "board tasks list --workspace <workspace-id> [--path <path>] [--state <state>] [--label <key=value>...] [--limit <1..100>] [--after <cursor>] [--as <agent>]",
      1,
      "board.task.list",
      "List a Workspace's board tasks.",
      { run: [board, "boardTasksList"] },
    ],
    [
      "board tasks show <task-id> [--as <agent>]",
      1,
      "board.task.show",
      "Show one task with its thread.",
      { run: [board, "boardTasksShow"] },
    ],
  ],
} as const;
