import type { TreeFragment } from "../../../command-tree/row/index.js";

const turn = () => import("../../turn/index.js");
const approval = () => import("../../approval/index.js");
const interaction = () => import("../../interaction/index.js");
const discovery = () => import("../../../import/index.js");

/** Turns, approvals, the inbox, questions to a person and session import. */
export const SESSION_TURN_LEAVES: TreeFragment["leaves"] = [
  [
    "session turn send --session <session-id> --prompt-stdin [--now | --queue] [--expected-revision <revision>] [--attach <path>...] [--wait] [--command-id <id>]",
    1,
    "turn.send",
    "Send stdin; resume if stopped. Queue unless --now; --attach adds images.",
    {
      example:
        "printf %s 'Explain this chart' | maia --json session turn send --session session_1 --prompt-stdin --attach chart.png",
      route: "--session",
      run: [turn, "runTurnSend"],
    },
  ],
  [
    "session turn check <session-id>",
    1,
    "turn.attachment.policy",
    "Check what a send may attach: executor support, size cap and types.",
    {
      example: "maia --json session turn check session_1",
      route: "<session-id>",
      run: [turn, "runTurnAttachments"],
    },
  ],
  [
    "session turn read <session-id> --attachment <sha256>",
    1,
    "turn.attachment.read",
    "Read a file a turn carried, by its digest; --json has its bytes.",
    {
      example: `maia --json session turn read session_1 --attachment ${"0".repeat(64)}`,
      route: "<session-id>",
      run: [turn, "runTurnAttachmentRead"],
    },
  ],
  [
    "session turn queue <session-id>",
    1,
    "turn.queue.list",
    "List the running turn and the queued turns in dispatch order.",
    {
      example: "maia --json session turn queue session_1",
      route: "<session-id>",
      run: [turn, "runTurnQueue"],
    },
  ],
  [
    "session turn queue list --session <session-id>",
    1,
    "turn.queue.list",
    "List a Session's running and queued turns.",
    {
      kind: "shortcut",
      route: "--session",
      run: [turn, "runTurnQueueList"],
    },
  ],
  [
    "session turn queue promote <turn-id> --expected-turn-revision <revision> [--command-id <id>]",
    1,
    "turn.queue.promote",
    "Run a queued turn next; interrupts a running turn.",
    {
      example:
        "maia --json session turn queue promote turn_2 --expected-turn-revision 1",
      route: "<turn-id>",
      run: [turn, "runTurnQueuePromote"],
    },
  ],
  [
    "session turn queue edit <turn-id> --expected-turn-revision <revision> --prompt-stdin [--command-id <id>]",
    1,
    "turn.queue.edit",
    "Replace a queued turn's text from stdin.",
    {
      example:
        "printf %s 'New text' | maia --json session turn queue edit turn_2 --expected-turn-revision 1 --prompt-stdin",
      route: "<turn-id>",
      run: [turn, "runTurnQueueEdit"],
    },
  ],
  [
    "session turn queue cancel <turn-id> --expected-turn-revision <revision> [--command-id <id>]",
    1,
    "turn.cancel",
    "Cancel a queued turn, as session turn cancel does.",
    {
      kind: "shortcut",
      route: "<turn-id>",
      run: [turn, "runTurnCancel"],
    },
  ],
  [
    "session turn cancel <turn-id> --expected-turn-revision <revision> [--command-id <id>]",
    1,
    "turn.cancel",
    "Cancel a queued turn at the turn's own revision.",
    {
      example:
        "maia --json session turn cancel turn_2 --expected-turn-revision 1 --command-id cancel-turn-2",
      route: "<turn-id>",
      run: [turn, "runTurnCancel"],
    },
  ],
  [
    "session turn show (<turn-id> | --session <session-id> --latest) [--include-content]",
    1,
    "turn.show",
    "Show a turn or a Session's latest turn; --include-content adds its text.",
    {
      example:
        "maia --json session turn show --session session_1 --latest --include-content",
      route: ["<turn-id>", "--session"],
      run: [turn, "runTurnShow"],
    },
  ],
  [
    "session turn wait <turn-id>... [--any] [--timeout <duration>]",
    1,
    "turn.wait",
    "Wait for turns to finish; a failed turn exits non-zero.",
    {
      example: "maia --json session turn wait turn_1 --timeout 10m",
      route: "<turn-id>",
      run: [turn, "runTurnWait"],
    },
  ],
  [
    "session turn interrupt <turn-id> --expected-session-revision <revision> [--command-id <id>]",
    1,
    "turn.interrupt",
    "Interrupt a running turn at its Session's revision.",
    {
      example:
        "maia --json session turn interrupt turn_1 --expected-session-revision 4 --command-id stop-turn-1",
      route: "<turn-id>",
      run: [turn, "runTurnInterrupt"],
    },
  ],
  [
    "session turn steer (<turn-id> --expected-session-revision <revision> --prompt-stdin [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
    1,
    ["turn.steer.preview", "turn.steer.confirm"],
    "Replace a running turn with the stdin prompt after a preview.",
    {
      example:
        "printf %s 'Use the other API' | maia --json session turn steer turn_1 --expected-session-revision 4 --prompt-stdin --dry-run",
      kind: "two-phase",
      route: "<turn-id>",
      run: [turn, "runTurnSteer"],
    },
  ],
  [
    "session approval list [--session <session-id>] [--all] [--limit <1..50>]",
    1,
    "approval.list",
    "List what workers wait on a person for.",
    {
      example: "maia --json session approval list --all",
      route: "--session",
      run: [approval, "runApprovalList"],
    },
  ],
  [
    "session approval show <approval-id>",
    1,
    "approval.show",
    "Show one approval request.",
    { route: "<approval-id>", run: [approval, "runApprovalShow"] },
  ],
  [
    "session approval approve <approval-id> [--for-session] [--as-coordinator] [--command-id <id>]",
    1,
    "approval.respond",
    "Approve a worker's request.",
    {
      example:
        "maia session approval approve approval_1 --command-id approve-1",
      gate: [approval, "gateApprovalDecision"],
      kind: "discriminant",
      route: "<approval-id>",
      run: [approval, "runApprovalApprove"],
    },
  ],
  [
    "session approval deny <approval-id> [--reason <text>] [--as-coordinator] [--command-id <id>]",
    1,
    "approval.respond",
    "Deny a worker's request.",
    {
      gate: [approval, "gateApprovalDecision"],
      kind: "discriminant",
      route: "<approval-id>",
      run: [approval, "runApprovalDeny"],
    },
  ],
  [
    "session approval answer <approval-id> (--text <answer> | --option <option-id> | --answers <json>) [--as-coordinator] [--command-id <id>]",
    1,
    "approval.respond",
    "Answer a worker's question.",
    {
      gate: [approval, "gateApprovalDecision"],
      kind: "discriminant",
      route: "<approval-id>",
      run: [approval, "runApprovalAnswer"],
    },
  ],
  [
    "inbox list [--state <open|snoozed|settled>] [--limit <1..50>]",
    1,
    "inbox.list",
    "List what waits for you on every Node.",
    { example: "maia --json inbox list", run: [approval, "runInboxList"] },
  ],
  [
    "inbox show <inbox-id>",
    1,
    "inbox.show",
    "Show one inbox item and the request it holds.",
    { route: "<inbox-id>", run: [approval, "runInboxShow"] },
  ],
  [
    "inbox approve <inbox-id> [--for-session] [--command-id <id>]",
    1,
    "inbox.respond",
    "Approve the request an inbox item holds.",
    {
      example: "maia inbox approve inbox_1 --command-id approve-1",
      gate: [approval, "gateInboxDecision"],
      kind: "discriminant",
      route: "<inbox-id>",
      run: [approval, "runInboxApprove"],
    },
  ],
  [
    "inbox deny <inbox-id> [--reason <text>] [--command-id <id>]",
    1,
    "inbox.respond",
    "Deny the request an inbox item holds.",
    {
      gate: [approval, "gateInboxDecision"],
      kind: "discriminant",
      route: "<inbox-id>",
      run: [approval, "runInboxDeny"],
    },
  ],
  [
    "inbox answer <inbox-id> (--text <answer> | --option <option-id> | --answers <json>) [--command-id <id>]",
    1,
    "inbox.respond",
    "Answer the question an inbox item holds.",
    {
      gate: [approval, "gateInboxDecision"],
      kind: "discriminant",
      route: "<inbox-id>",
      run: [approval, "runInboxAnswer"],
    },
  ],
  [
    "inbox settle <inbox-id> [--expected-revision <revision>] [--command-id <id>]",
    1,
    "inbox.settle",
    "Settle a result you have read; it leaves the open list.",
    { route: "<inbox-id>", run: [approval, "runInboxSettle"] },
  ],
  [
    "inbox snooze <inbox-id> --until <timestamp> [--expected-revision <revision>] [--command-id <id>]",
    1,
    "inbox.snooze",
    "Hide an item until a time; it reads open again then.",
    { route: "<inbox-id>", run: [approval, "runInboxSnooze"] },
  ],
  [
    "session answer <session-id> <answer> --prompt <approval-id> [--as-coordinator] [--command-id <id>]",
    1,
    "approval.respond",
    "Answer a Session's prompt.",
    {
      gate: [approval, "gateSessionAnswer"],
      kind: "discriminant",
      route: "<session-id>",
      run: [approval, "runSessionAnswer"],
    },
  ],
  [
    "session interaction create --input-stdin",
    1,
    "interaction.create",
    "Ask a person a question for an idle Session.",
    { run: [interaction, "runInteractionCreate"] },
  ],
  [
    "session interaction list --session <session-id> --project <project-id> [--status <pending|answered|cancelled|expired>] [--limit <1..100>] [--after <cursor>]",
    1,
    "interaction.list",
    "List a Session's questions.",
    { run: [interaction, "runInteractionList"] },
  ],
  [
    "session interaction show <interaction-id>",
    1,
    "interaction.show",
    "Show one question.",
    { run: [interaction, "runInteractionShow"] },
  ],
  [
    "session interaction respond --input-stdin",
    1,
    "interaction.respond",
    "Record an answer to a question.",
    { run: [interaction, "runInteractionRespond"] },
  ],
  [
    "session interaction cancel --input-stdin",
    1,
    "interaction.cancel",
    "Cancel a question.",
    { run: [interaction, "runInteractionCancel"] },
  ],
  [
    "import scan [--source claude,codex] [--since <days>d] [--root <path>] [--running] [--adopted | --not-adopted] [--include-content] [--limit <1..100>] [--after <cursor>]",
    1,
    "discovery.sessions.list",
    "Find Claude Code and Codex sessions to adopt.",
    {
      example: "maia --json import scan --source codex --since 7d",
      run: [discovery, "runScan"],
    },
  ],
];
