import type { GroupRow, LeafRow } from "./row.js";

/** The approval fragment of the command tree: group summaries and leaves. */

export const APPROVAL_GROUPS: readonly GroupRow[] = [
  ["approvals", "What workers wait on a person for."],
  ["interaction", "Record-only questions to a person."],
];

export const APPROVAL_LEAVES: readonly LeafRow[] = [
  [
    "interaction create --input-stdin",
    1,
    "interaction.create",
    "Ask a person a question for an idle Session.",
  ],
  [
    "interaction list <project-id> <session-id> [--status <pending|answered|cancelled|expired>] [--limit <1..100>] [--after <cursor>]",
    1,
    "interaction.list",
    "List a Session's questions.",
  ],
  [
    "interaction show <interaction-id>",
    1,
    "interaction.show",
    "Show one question.",
  ],
  [
    "interaction respond --input-stdin",
    1,
    "interaction.respond",
    "Record an answer to a question.",
  ],
  [
    "interaction cancel --input-stdin",
    1,
    "interaction.cancel",
    "Cancel a question.",
  ],
  [
    "approvals list [--session <session-id>] [--all] [--limit <1..50>]",
    1,
    "approval.list",
    "List what workers wait on a person for.",
    { example: "maia --json approvals list --all" },
  ],
  [
    "approvals show <approval-id>",
    1,
    "approval.show",
    "Show one approval request.",
  ],
  [
    "approve <approval-id> [--for-session] [--command-id <id>]",
    1,
    "approval.respond",
    "Approve a worker's request.",
    {
      example: "maia approve approval_1 --command-id approve-1",
      kind: "discriminant",
    },
  ],
  [
    "deny <approval-id> [--reason <text>] [--command-id <id>]",
    1,
    "approval.respond",
    "Deny a worker's request.",
    { kind: "discriminant" },
  ],
  [
    "answer <approval-id> (--text <answer> | --option <option-id>) [--command-id <id>]",
    1,
    "approval.respond",
    "Answer a worker's question.",
    { kind: "discriminant" },
  ],
];
