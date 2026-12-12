const board = () => import("../index.js");

/**
 * The agent work board: messages in threads, and tasks people and agents claim, hold on a lease and settle.
 *
 * The usage and availability of `board tasks list` and `board tasks show` are
 * generated from the catalog lock by `scripts/command-tree.mjs`: change its
 * settings, not those lines, and run `pnpm pins:write`.
 */
export const BOARD_TREE = {
  groups: [
    ["board", "The agent work board."],
    ["board tasks", "Tasks agents claim, hold on a lease and settle."],
  ],
  leaves: [
    [
      "board post <path> <text> --workspace <workspace-id> [--label <key=value>...] [--as <agent>] [--command-id <id>]",
      1,
      "board.message.post",
      "Start a thread under a path; it is not a task.",
      {
        example:
          "maia board post dev 'Plan the login fix.' --workspace workspace_1",
        run: [board, "boardPost"],
      },
    ],
    [
      "board reply <thread-id> <text> [--label <key=value>...] [--as <agent>] [--command-id <id>]",
      1,
      "board.message.reply",
      "Add a message to a thread, a task's thread included.",
      { run: [board, "boardReply"] },
    ],
    [
      "board read <path> --workspace <workspace-id> [--as <agent>] [--limit <1..100>] [--after <cursor>]",
      1,
      "board.path.read",
      "List the threads under a path, newest activity first.",
      {
        example: "maia board read dev --workspace workspace_1",
        run: [board, "boardRead"],
      },
    ],
    [
      "board show <thread-id> [--as <agent>] [--limit <1..100>] [--after <cursor>]",
      1,
      "board.thread.show",
      "Show a thread with its messages in order.",
      { run: [board, "boardShow"] },
    ],
    [
      "board tasks create --workspace <workspace-id> --path <path> --text <text> [--label <key=value>...] [--needs <task-id>...] [--priority <urgent|high|normal|low>] [--triage] [--as <agent>] [--command-id <id>]",
      1,
      ["board.task.create", "board.task.promote"],
      "Create a task, in triage or waiting until every task it needs completes.",
      {
        example:
          "maia board tasks create --workspace workspace_1 --path dev --text 'Fix the login.'",
        kind: "composite",
        run: [board, "boardTasksCreate"],
      },
    ],
    [
      "board tasks create <thread-id> --workspace <workspace-id> [--needs <task-id>...] [--as <agent>] [--command-id <id>]",
      1,
      ["board.task.create", "board.task.promote"],
      "Turn a thread into a task; its root text and author stay.",
      { kind: "composite", run: [board, "boardTasksCreate"] },
    ],
    [
      "board tasks plan <file.json> --workspace <workspace-id> [--as <agent>] [--command-id <id>]",
      1,
      "board.task.plan",
      "Create the tasks of a plan file (- reads standard input) at once.",
      {
        example: "maia board tasks plan - --workspace workspace_1",
        run: [board, "boardTasksPlan"],
      },
    ],
    [
      "board tasks claim (<task-id> --expected-revision <revision> | --workspace <workspace-id> --path <path> [--label <key=value>...]) [--lease <duration>] [--as <agent>] [--command-id <id>]",
      1,
      "board.task.claim",
      "Claim a task, or the next ready one under a path, for a claim token.",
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
      "Cancel a triage, ready, waiting, claimed, in-review or blocked task.",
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
      "board tasks assign <task-id> (--for <agent-id> | --person <principal-id> | --pool) --expected-revision <revision> [--as <agent>] [--command-id <id>]",
      1,
      "board.task.assign",
      "Keep an open task for one Agent or person, or return it to the pool.",
      {
        example: `maia board tasks assign task_1 --for agent_${"0".repeat(32)} --expected-revision 1`,
        run: [board, "boardTasksAssign"],
      },
    ],
    [
      "board tasks update <task-id> [--text <text>] [--label <key=value>...] [--path <path>] [--priority <urgent|high|normal|low>] [--state <accepted|in_review|claimed>] --expected-revision <revision> [--as <agent>] [--command-id <id>]",
      1,
      "board.task.update",
      "Change a task's text, labels, path or priority, or accept or review it.",
      {
        example:
          "maia board tasks update task_1 --priority high --expected-revision 1",
        run: [board, "boardTasksUpdate"],
      },
    ],
    [
      "board tasks delegate (<task-id> [--harness <executor-id>] [--model <id>] [--expected-revision <revision>] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["board.task.delegate.preview", "board.task.delegate.confirm"],
      "Start a Session with the task as its goal and hand it the task.",
      {
        example: "maia board tasks delegate task_1 --harness codex-cli --yes",
        kind: "two-phase",
        run: [board, "boardTasksDelegate"],
      },
    ],
    [
      "board tasks needs <task-id> (<task-id>... | --none) --expected-revision <revision> [--as <agent>] [--command-id <id>]",
      1,
      "board.task.needs.replace",
      "Replace what a ready or waiting task waits on.",
      {
        example: "maia board tasks needs task_2 task_1 --expected-revision 1",
        run: [board, "boardTasksNeeds"],
      },
    ],
    [
      "board tasks list [--workspace <workspace-id>] [--session <session-id>] [--project <project-id>] [--in-project <project-id>] [--path <path>] [--state <state>] [--label <key=value>...] [--limit <1..100>] [--after <cursor>] [--as <agent>]",
      1,
      "board.task.list",
      "List tasks by Workspace or Project, or those a Session or Project holds.",
      {
        example: "maia board tasks list --session session_1",
        run: [board, "boardTasksList"],
      },
    ],
    [
      "board tasks show <task-id> [--limit <1..100>] [--after <cursor>] [--as <agent>]",
      1,
      "board.task.show",
      "Show one task with its thread.",
      { run: [board, "boardTasksShow"] },
    ],
  ],
} as const;
