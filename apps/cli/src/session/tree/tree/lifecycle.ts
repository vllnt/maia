import type { TreeFragment } from "../../../command-tree/row/index.js";

const session = () => import("../../index.js");
const move = () => import("../../move/index.js");
const discovery = () => import("../../../import/index.js");
/** `session attach` with the discovery commands' runner for its native form, loaded when that form runs. */
const attach = () =>
  session().then(({ sessionAttachRunner }) => ({
    runSessionAttach: sessionAttachRunner(() =>
      discovery().then(({ runAttachNative }) => runAttachNative),
    ),
  }));
const goal = () => import("../../../goal/index.js");
const github = () => import("../../../github/index.js");
const background = () => import("../../background/index.js");

/** Pausing, starting, stopping and archiving a Session, its Git state, background work, history and messages. */
export const SESSION_LIFECYCLE_LEAVES: TreeFragment["leaves"] = [
  [
    "session pause (<session-id> [--expected-revision <revision>] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
    1,
    ["session.pause.preview", "session.pause.confirm"],
    "Pause a Session's goal and its agents after a preview.",
    {
      example: "maia --json session pause session_1 --dry-run",
      kind: "two-phase",
      route: "<session-id>",
      run: [goal, "runSessionPause"],
    },
  ],
  [
    "session pin <session-id> --expected-revision <revision> [--off] [--command-id <id>]",
    1,
    "session.pin",
    "Pin a Session; --off unpins it.",
    {
      example: "maia --json session pin session_1 --expected-revision 2",
      route: "<session-id>",
      run: [session, "runSessionPin"],
    },
  ],
  [
    "session usage-limit set <session-id> <at-reset|resume-now|snooze> --expected-revision <revision> [--command-id <id>]",
    1,
    "session.usage-limit.set",
    "Change when a usage-limited Session resumes or snooze its attention.",
    {
      example:
        "maia --json session usage-limit set session_1 resume-now --expected-revision 2",
      route: "<session-id>",
      run: [session, "runSessionUsageLimit"],
    },
  ],
  [
    "session rename <session-id> --title <text> --expected-revision <revision> [--command-id <id>]",
    1,
    "session.rename",
    "Rename a Session.",
    {
      example:
        "maia --json session rename session_1 --title 'Fix the build' --expected-revision 2",
      route: "<session-id>",
      run: [session, "runSessionRename"],
    },
  ],
  [
    "session set <session-id> [--model <id>] [--effort <level|default>] --expected-revision <revision> [--command-id <id>]",
    1,
    "session.settings.set",
    "Set the model or effort of a Session's next turn.",
    {
      example:
        "maia --json session set session_1 --effort high --expected-revision 2",
      route: "<session-id>",
      run: [session, "runSessionSettings"],
    },
  ],
  [
    "session start <session-id> [--expected-revision <revision>] [--command-id <id>] [--timeout <duration> | --no-wait] [--wait]",
    1,
    "session.start",
    "Start a Session and wait for it.",
    {
      example: "maia --json session start session_1",
      route: "<session-id>",
      run: [session, "runSessionStart"],
    },
  ],
  [
    "session stop <session-id> --expected-revision <revision> [--command-id <id>] [--children]",
    1,
    "session.stop",
    "Stop a Session and optionally its descendants.",
    {
      example:
        "maia --json session stop session_1 --expected-revision 2 --command-id stop-1",
      route: "<session-id>",
      run: [session, "runSessionStop"],
    },
  ],
  [
    "session resume <session-id> --expected-revision <revision> [--command-id <id>] [--timeout <duration> | --no-wait]",
    1,
    "session.resume",
    "Resume a stopped Session and wait for it.",
    {
      example: "maia --json session resume session_1 --expected-revision 4",
      route: "<session-id>",
      run: [session, "runSessionResume"],
    },
  ],
  [
    "session archive <session-id> --expected-revision <revision> [--summary <text>] [--transcript <path>] [--command-id <id>]",
    1,
    "session.archive",
    "Archive a Session and retire its worktree.",
    {
      example:
        "maia --json session archive session_1 --expected-revision 3 --command-id archive-1",
      route: "<session-id>",
      run: [session, "runSessionArchive"],
    },
  ],
  [
    "session unarchive <session-id> --expected-revision <revision> [--command-id <id>]",
    1,
    "session.unarchive",
    "Restore an archived Session; it comes back stopped.",
    {
      example: "maia --json session unarchive session_1 --expected-revision 4",
      route: "<session-id>",
      run: [session, "runSessionUnarchive"],
    },
  ],
  [
    "session read <session-id> [--command-id <id>]",
    1,
    "session.read.mark",
    "Mark a Session read for you.",
    {
      example: "maia --json session read session_1",
      route: "<session-id>",
      run: [session, "runSessionRead"],
    },
  ],
  [
    "session snooze <session-id> --until <time|duration> [--command-id <id>]",
    1,
    "session.snooze.set",
    "Hide a Session from your list until then.",
    {
      example: "maia --json session snooze session_1 --until 1h",
      route: "<session-id>",
      run: [session, "runSessionSnooze"],
    },
  ],
  [
    "session unsnooze <session-id> [--command-id <id>]",
    1,
    "session.snooze.clear",
    "Show a snoozed Session again.",
    {
      example: "maia --json session unsnooze session_1",
      route: "<session-id>",
      run: [session, "runSessionUnsnooze"],
    },
  ],
  [
    "session move <session-id> --to-node <name> [--project <id> | --workspace <id>] [--expected-revision <revision>] [--summary <text> | --summary-stdin] [--no-start] [--command-id <id>] [--dry-run | --confirm-stdin | --yes]",
    1,
    "session.archive",
    "Start a Session on another Node from its summary alone.",
    {
      example:
        "maia session move session_1 --to-node worker-2 --project project_2 --dry-run",
      kind: "composite",
      route: "<session-id>",
      run: [move, "runSessionMove"],
    },
  ],
  [
    "session diff <session-id> [--stat]",
    1,
    "session.diff",
    "Show a coding Session's changes.",
    {
      example: "maia session diff session_1 --stat",
      route: "<session-id>",
      run: [session, "runSessionDiff"],
    },
  ],
  [
    "session git status <session-id>",
    1,
    "session.git.status",
    "Show a coding Session's branch, changes and commits ahead and behind.",
    {
      example: "maia --json session git status session_1",
      route: "<session-id>",
      run: [session, "runSessionGitStatus"],
    },
  ],
  [
    "session ship (<session-id> [--commit-message <text>] [--title <text>] [--body <text>] [--draft] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
    1,
    ["session.git.ship.preview", "session.git.ship.confirm"],
    "Ship a Session's work to its pull request after a preview.",
    {
      example: "maia --json session ship session_1 --dry-run",
      kind: "two-phase",
      route: "<session-id>",
      run: [github, "runSessionShip"],
    },
  ],
  [
    "session background list --session <session-id>",
    1,
    "session.background.list",
    "List the jobs a Session runs after its turn, and those ended lately.",
    {
      example: "maia --json session background list --session session_1",
      route: "--session",
      run: [background, "runSessionBackgroundList"],
    },
  ],
  [
    "session background stop (<job-id> --session <session-id> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
    1,
    ["session.background.cancel.preview", "session.background.cancel.confirm"],
    "Stop one background job of a Session after a preview.",
    {
      example:
        "maia --json session background stop task_1 --session session_1 --dry-run",
      kind: "two-phase",
      route: "--session",
      run: [background, "runSessionBackgroundStop"],
    },
  ],
  [
    "session observe [<session-id>...] [--stall-after <duration>]",
    0,
    "session.observe",
    "Stream Session state changes and stalls.",
    {
      example: "maia --json session observe --stall-after 5m",
      run: [session, "runSessionObserve"],
    },
  ],
  [
    "session attach (<session-id> [--after <epoch>:<sequence>] [--no-follow] | --runtime <executor-id> --external-id <id> [--cwd <dir>] [--workspace <workspace-id>] [--attest-ended] [--host-authority [--permission <mode>]] [--role <worker|orchestrator>] [--label <key=value>...] [--title <title>] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
    1,
    ["session.attach", "session.adopt.preview", "session.adopt.confirm"],
    "Follow Session items or attach a native session.",
    {
      example: "maia session attach session_1",
      kind: "composite",
      route: "<session-id>",
      run: [attach, "runSessionAttach"],
    },
  ],
  [
    "session detach (<session-id> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
    1,
    ["session.detach.preview", "session.detach.confirm"],
    "Release a Session's claim on its native session after a preview.",
    {
      example: "maia --json session detach session_1 --dry-run",
      kind: "two-phase",
      route: "<session-id>",
      run: [discovery, "runSessionDetach"],
    },
  ],
  [
    "session events list --session <session-id> [--limit <1..32>] [--after <session-cursor>]",
    0,
    "session.events.list",
    "List a Session's events.",
    { route: "--session", run: [session, "runSessionEventsList"] },
  ],
  [
    "session history read <session-id|claude:<id>|codex:<id>> [--offset <n>] [--limit <1..50>]",
    1,
    "session.history.read",
    "Read a Session's or vendor session's history.",
    {
      route: "<session-id|claude:<id>|codex:<id>>",
      run: [discovery, "runHistoryRead"],
    },
  ],
  [
    "session history search <session-id> <text> [--offset <n>] [--limit <1..50>]",
    1,
    "session.history.search",
    "Find literal text in a Session's history.",
    {
      example: 'maia session history search session_1 "build failed"',
      route: "<session-id>",
      run: [discovery, "runHistorySearch"],
    },
  ],
  [
    "session adopt (<claude|codex>:<native-id> --workspace <workspace-id> [--attest-ended] [--host-authority [--permission <mode>]] [--role <worker|orchestrator>] [--label <key=value>...] [--title <title>] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
    1,
    ["session.adopt.preview", "session.adopt.confirm"],
    "Adopt a Claude or Codex session after a preview.",
    {
      example:
        "maia --json session adopt codex:019a --workspace workspace_1 --dry-run",
      kind: "two-phase",
      run: [discovery, "runAdopt"],
    },
  ],
  [
    "session import (--from <file> [--dry-run | --yes] | --confirm-stdin)",
    1,
    ["session.adopt.preview", "session.adopt.confirm"],
    "Preview and import sessions listed in a file.",
    {
      example: "maia --json session import --from sessions.json --dry-run",
      kind: "composite",
      run: [discovery, "runImport"],
    },
  ],
  [
    "session agent-permission set (--input-stdin (--dry-run | --yes) | --confirm-stdin)",
    1,
    ["session.agent-permission.preview", "session.agent-permission.confirm"],
    "Grant or change an agent permission after a preview.",
    { kind: "two-phase", run: [session, "runAgentPermissionSet"] },
  ],
  [
    "session message send --session <recipient-session-id> --attached --subject <text> --body-stdin [--command-id <id>]",
    1,
    "session.message.send",
    "Send a message to another Session.",
    { run: [session, "runSessionMessageSend"] },
  ],
  [
    "session inbox check --attached [--limit <1..16>]",
    1,
    "session.inbox.check",
    "Check this Session's inbox.",
    { run: [session, "runSessionInboxCheck"] },
  ],
  [
    "session inbox ack <delivery-id> --attached --expected-mailbox-revision <revision> [--command-id <id>]",
    1,
    "session.inbox.ack",
    "Acknowledge one message delivered to this Session.",
    { run: [session, "runSessionInboxAck"] },
  ],
];
