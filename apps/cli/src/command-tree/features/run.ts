import type { GroupRow, LeafRow } from "./row.js";

/** The run fragment of the command tree: group summaries and leaves. */

export const RUN_GROUPS: readonly GroupRow[] = [
  ["run", "Orchestration runs and the durable Run ledger."],
  ["run task", "A run's tasks."],
  ["run inbox", "Run and dispatch inboxes."],
  ["run question", "Questions on a dispatch."],
  ["run dispatch", "A run's dispatch."],
  ["run ledger", "The durable Run ledger."],
  ["run ledger task", "Ledger tasks."],
];

export const RUN_LEAVES: readonly LeafRow[] = [
  [
    "run create <workspace-id> <terminal-id> --graph-stdin [--command-id <id>]",
    1,
    "run.create",
    "Create an orchestration run from a task graph.",
  ],
  [
    "run list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]",
    1,
    "run.list",
    "List a Workspace's runs.",
  ],
  ["run show <run-id>", 1, "run.show", "Show one run."],
  [
    "run task list <run-id> [--limit <1..32>] [--after <cursor>]",
    1,
    "run.task.list",
    "List a run's tasks.",
  ],
  [
    "run task show <run-id> <task-id>",
    1,
    "run.task.show",
    "Show one run task.",
  ],
  [
    "run inbox check <run-id> --owner <run|dispatch> --owner-id <id> --coordinator-epoch 1 [--limit <1..16>]",
    1,
    "run.inbox.check",
    "Check a run or dispatch inbox.",
  ],
  [
    "run inbox ack <run-id> --owner <run|dispatch> --owner-id <id> --delivery-id <id> --expected-mailbox-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
    1,
    "run.inbox.ack",
    "Acknowledge one inbox delivery.",
  ],
  [
    "run question open <run-id> <dispatch-id> --subject <text> --body-stdin --expected-run-revision <revision> --expected-dispatch-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
    1,
    "run.question.open",
    "Open a question on a dispatch.",
  ],
  [
    "run question reply <run-id> <dispatch-id> <question-id> --answer-stdin --expected-run-revision <revision> --expected-dispatch-revision <revision> --expected-question-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
    1,
    "run.question.reply",
    "Reply to a dispatch question.",
  ],
  [
    "run question cancel <run-id> <dispatch-id> <question-id> --expected-run-revision <revision> --expected-dispatch-revision <revision> --expected-question-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
    1,
    "run.question.cancel",
    "Cancel a dispatch question.",
  ],
  [
    "run dispatch show <run-id>",
    1,
    "run.dispatch.show",
    "Show a run's dispatch.",
  ],
  [
    "run dispatch settle-terminal <run-id> <dispatch-id> --expected-run-revision <revision> --expected-dispatch-revision <revision> --coordinator-epoch 1 [--command-id <id>]",
    1,
    "run.dispatch.settle-terminal",
    "Settle a dispatch whose terminal ended.",
  ],
  [
    "run ledger create <workspace-id> --graph-stdin [--command-id <id>]",
    1,
    "run.ledger.create",
    "Create a ledger run from a task graph.",
  ],
  [
    "run ledger list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]",
    1,
    "run.ledger.list",
    "List a Workspace's ledger runs.",
  ],
  [
    "run ledger task list <run-id> [--ready]",
    1,
    "run.ledger.task.list",
    "List a ledger run's tasks.",
  ],
  [
    "run ledger task show <run-id> <task-id>",
    1,
    "run.ledger.task.show",
    "Show one ledger task.",
  ],
  [
    "run ledger task dispatch <run-id> <task-id> --session <session-id> --expected-task-revision <revision> --expected-session-revision <revision> [--command-id <id>]",
    1,
    "run.ledger.task.dispatch",
    "Dispatch a ledger task to a Session.",
  ],
  [
    "run ledger task settle <run-id> <task-id> --session <session-id> --outcome <succeeded|failed> --expected-task-revision <revision> --evidence-stdin [--turn <turn-id>] [--command-id <id>]",
    1,
    "run.ledger.task.settle",
    "Settle a ledger task with evidence.",
  ],
];
