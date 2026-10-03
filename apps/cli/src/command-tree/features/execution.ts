import type { GroupRow, LeafRow } from "./row.js";

/** The execution fragment of the command tree: group summaries and leaves. */

export const EXECUTION_GROUPS: readonly GroupRow[] = [
  ["execution", "Execution environments, worktrees and placements."],
  ["execution command", "Commands in an execution instance."],
  ["execution file", "Files in an execution instance."],
  ["execution checkpoint", "Execution checkpoints."],
  ["execution worktree", "Project worktrees."],
  ["execution worktree remove", "Reviewed worktree removal."],
  ["execution placement", "Where Sessions and attempts run."],
  ["execution placement create", "Place a Session or attempt."],
  ["execution placement show", "Show a placement."],
];

export const EXECUTION_LEAVES: readonly LeafRow[] = [
  [
    "execution catalog",
    1,
    "execution.catalog.get",
    "List the execution environments this Node offers.",
  ],
  [
    "execution command run <instance-id> --expected-revision <revision> [--command-id <id>] -- <absolute-executable> [arguments...]",
    1,
    "execution.command.run",
    "Run one command in an execution instance.",
  ],
  [
    "execution file read <instance-id> <relative-path> --expected-revision <revision> [--command-id <id>]",
    1,
    "execution.file.read",
    "Read one file from an execution instance.",
  ],
  [
    "execution checkpoint create <instance-id> --expected-instance-revision <revision> [--command-id <id>]",
    1,
    "execution.checkpoint.create",
    "Checkpoint an execution instance.",
  ],
  [
    "execution checkpoint show <checkpoint-id>",
    1,
    "execution.checkpoint.show",
    "Show one execution checkpoint.",
  ],
  [
    "execution worktree create <project-id> <repository-id> <base-revision> --expected-project-revision <revision> [--command-id <id>]",
    1,
    "execution.worktree.create",
    "Create a Git worktree for a Project repository.",
  ],
  [
    "execution worktree import <project-id> <repository-id> <root-path> --expected-project-revision <revision> [--command-id <id>]",
    1,
    "execution.worktree.import",
    "Import an existing worktree into a Project.",
  ],
  [
    "execution worktree status <workspace-id>",
    1,
    "execution.worktree.status",
    "Show a worktree's status.",
  ],
  [
    "execution worktree reconcile <operation-id> --expected-operation-revision <revision> [--command-id <id>]",
    1,
    "execution.worktree.reconcile",
    "Finish an interrupted worktree operation.",
  ],
  [
    "execution worktree remove plan <workspace-id>",
    1,
    "execution.worktree.remove.plan",
    "Plan the removal of a worktree.",
  ],
  [
    "execution worktree remove apply <workspace-id> <plan-id> --plan-digest <digest> --expected-workspace-revision <revision> [--command-id <id>]",
    1,
    "execution.worktree.remove.apply",
    "Remove a worktree with a reviewed plan.",
  ],
  [
    "execution placement create session <session-id> <instance-id> --expected-session-revision <revision> --expected-workspace-revision <revision> --expected-instance-revision <revision> [--command-id <id>]",
    1,
    "execution.placement.create",
    "Place a Session on an execution instance.",
    { kind: "discriminant" },
  ],
  [
    "execution placement create attempt <run-id> <task-id> <attempt-id> <instance-id> --expected-attempt-revision <revision> --expected-workspace-revision <revision> --expected-instance-revision <revision> [--command-id <id>]",
    1,
    "execution.placement.create",
    "Place a run attempt on an execution instance.",
    { kind: "discriminant" },
  ],
  [
    "execution placement show session <session-id>",
    1,
    "execution.placement.show",
    "Show where a Session is placed.",
    { kind: "discriminant" },
  ],
  [
    "execution placement show attempt <attempt-id>",
    1,
    "execution.placement.show",
    "Show where a run attempt is placed.",
    { kind: "discriminant" },
  ],
];
