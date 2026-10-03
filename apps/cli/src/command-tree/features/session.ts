import type { GroupRow, LeafRow } from "./row.js";

/** The session fragment of the command tree: group summaries and leaves. */

export const SESSION_GROUPS: readonly GroupRow[] = [
  ["session", "Sessions: workers that run in a Workspace."],
  ["session inbox", "This Session's inbox."],
  ["session message", "Messages between Sessions."],
  ["session agent-permission", "Agent permission grants."],
  ["session relocate", "Move a Session to another placement."],
  ["turn", "Turns sent to a Session."],
];

export const SESSION_LEAVES: readonly LeafRow[] = [
  [
    "session archive <session-id> --expected-revision <revision> [--command-id <id>]",
    1,
    "session.archive",
    "Archive a Session and retire its worktree.",
    {
      example:
        "maia --json session archive session_1 --expected-revision 3 --command-id archive-1",
    },
  ],
  [
    "session create (<workspace-id> | --workspace <workspace-id> | --project <project-id>) [--command-id <id>] [--role <worker|orchestrator>] [--connection <connection-id> [--executor <codex-cli|claude-code>] [--model <id>] | --executor <codex-cli|claude-code> | --agent-definition <key> --agent-definition-version <version> --agent-definition-digest <sha256>] [--base <branch-tag-or-commit>] [--message <text> | --prompt-stdin | --from-file <path>]",
    0,
    "session.create",
    "Create a Session, optionally starting it with a first message.",
    {
      example:
        "maia --json session create workspace_1 --executor codex-cli --message 'Fix the build' --command-id create-1",
    },
  ],
  [
    "session diff <session-id> [--stat]",
    1,
    "session.diff",
    "Show the changes a coding Session made.",
    { example: "maia session diff session_1 --stat" },
  ],
  [
    "session events <session-id> [--limit <1..32>] [--after <session-cursor>]",
    0,
    "session.events.list",
    "List a Session's events.",
  ],
  [
    "session inbox ack <delivery-id> --attached --expected-mailbox-revision <revision> [--command-id <id>]",
    1,
    "session.inbox.ack",
    "Acknowledge one message delivered to this Session.",
  ],
  [
    "session agent-permission preview --input-stdin",
    1,
    "session.agent-permission.preview",
    "Preview an agent permission grant.",
  ],
  [
    "session agent-permission confirm --input-stdin",
    1,
    "session.agent-permission.confirm",
    "Confirm a previewed agent permission grant.",
  ],
  [
    "session inbox check --attached [--limit <1..16>]",
    1,
    "session.inbox.check",
    "Check this Session's inbox.",
  ],
  [
    "session list (--project <project-id> | --all) [--state <state>[,<state>...]] [--attention] [--limit <1..100>] [--after <cursor>]",
    0,
    "session.list",
    "List Sessions of a Project, or all of them.",
    { example: "maia --json session list --all --attention" },
  ],
  [
    "session message send <recipient-session-id> --attached --subject <text> --body-stdin [--command-id <id>]",
    1,
    "session.message.send",
    "Send a message to another Session.",
  ],
  [
    "session observe [<session-id>...] [--stall-after <10..86400 seconds>]",
    0,
    "session.observe",
    "Stream Session state changes and stalls.",
    { example: "maia --json session observe --stall-after 300" },
  ],
  [
    "session resume <session-id> --expected-revision <revision> [--command-id <id>]",
    1,
    "session.resume",
    "Resume a stopped Session.",
  ],
  [
    "session show <session-id>",
    0,
    "session.show",
    "Show one Session.",
    { example: "maia --json session show session_1" },
  ],
  [
    "session start <session-id> --expected-revision <revision> [--command-id <id>] [--wait]",
    1,
    "session.start",
    "Start a Session.",
    {
      example:
        "maia --json session start session_1 --expected-revision 1 --command-id start-1",
    },
  ],
  [
    "session stop <session-id> --expected-revision <revision> [--command-id <id>]",
    1,
    "session.stop",
    "Stop a Session.",
    {
      example:
        "maia --json session stop session_1 --expected-revision 2 --command-id stop-1",
    },
  ],
  [
    "session relocate plan <session-id> --expected-session-revision <revision> --expected-placement-revision <revision> --expected-epoch <epoch>",
    1,
    "execution.relocation.plan",
    "Plan moving a Session to another placement.",
  ],
  [
    "session relocate apply <session-id> <plan-id> --plan-digest <digest> --expected-session-revision <revision> --expected-placement-revision <revision> --expected-epoch <epoch> [--command-id <id>]",
    1,
    "execution.relocation.apply",
    "Move a Session with a reviewed plan.",
  ],
  [
    "session relocate show <relocation-id>",
    1,
    "execution.relocation.show",
    "Show one relocation.",
  ],
  [
    "session relocate reconcile <relocation-id> --expected-operation-revision <revision> [--command-id <id>]",
    1,
    "execution.relocation.reconcile",
    "Finish an interrupted relocation.",
  ],
  [
    "session adopt <claude|codex>:<native-id> --workspace <workspace-id> [--attest-ended] [--command-id <id>]",
    1,
    "session.adopt.preview",
    "Preview adopting a Claude Code or Codex session.",
  ],
  [
    "session adopt-confirm <adopt-preview-id>",
    1,
    "session.adopt.confirm",
    "Confirm a previewed adoption.",
  ],
  [
    "session history <session-id|claude:<id>|codex:<id>> [--offset <n>] [--limit <1..50>]",
    1,
    "session.history.read",
    "Read a Session's or vendor session's history.",
  ],
  [
    "session attach <session-id> [--after <epoch>:<sequence>] [--no-follow]",
    1,
    "session.attach",
    "Follow a Session's live items.",
    { example: "maia session attach session_1" },
  ],
  [
    "turn interrupt <turn-id> --expected-revision <revision> [--command-id <id>]",
    1,
    "turn.interrupt",
    "Interrupt a running turn.",
    {
      example:
        "maia --json turn interrupt turn_1 --expected-revision 1 --command-id stop-turn-1",
    },
  ],
  [
    "turn send <session-id> --prompt-stdin --expected-revision <revision> [--command-id <id>]",
    1,
    "turn.send",
    "Send a turn to a Session from standard input.",
    {
      example:
        "printf %s 'Explain the build' | maia --json turn send session_1 --prompt-stdin --expected-revision 2 --command-id send-1",
    },
  ],
  [
    "turn show <turn-id> [--include-content]",
    1,
    "turn.show",
    "Show one turn.",
    { example: "maia --json turn show turn_1 --include-content" },
  ],
  [
    "turn wait <turn-id>... [--any] [--timeout <1..86400 seconds>]",
    1,
    "turn.wait",
    "Wait for turns to finish.",
    { example: "maia --json turn wait turn_1 --timeout 600" },
  ],
];
