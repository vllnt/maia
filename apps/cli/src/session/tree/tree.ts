import type { TreeFragment } from "../../command-tree/index.js";

const session = () => import("../index.js");
const move = () => import("../move/index.js");
const fork = () => import("../fork/index.js");
const setup = () => import("../setup/index.js");
const checkpoint = () => import("../checkpoint/index.js");
const switchSession = () => import("../switch/index.js");
const spawn = () => import("../spawn/index.js");
const turn = () => import("../turn/index.js");
const approval = () => import("../approval/index.js");
const interaction = () => import("../interaction/index.js");
const discovery = () => import("../../import/index.js");
/** `session attach` with the discovery commands' runner for its native form, loaded when that form runs. */
const attach = () =>
  session().then(({ sessionAttachRunner }) => ({
    runSessionAttach: sessionAttachRunner(() =>
      discovery().then(({ runAttachNative }) => runAttachNative),
    ),
  }));
const command = () => import("../command/index.js");
const goal = () => import("../../goal/index.js");
const browser = () => import("../browser/index.js");
const github = () => import("../../github/index.js");
const background = () => import("../background/index.js");

/** Sessions with their turns, approvals and questions, the inbox over them, and session import. */
export const SESSION_TREE: TreeFragment = {
  groups: [
    ["session", "Sessions in a Workspace."],
    ["session background", "Work a Session still runs after its turn."],
    ["session browser", "Node-owned headless browser."],
    ["session browser preview", "The Project's dev server in the browser."],
    ["session events", "Session events."],
    ["session git", "A coding Session's Git state."],
    ["session history", "Session transcripts."],
    ["session placement", "Where a Session can run."],
    ["session defaults", "Session creation defaults."],
    ["session inbox", "Session inbox."],
    ["session message", "Messages between Sessions."],
    ["session agent-permission", "Agent permission grants."],
    ["session setup", "Worktree setup scripts."],
    ["session checkpoint", "A coding Session's file checkpoints."],
    ["session tools", "A Session's tools."],
    ["session spawn-caps", "Child spawn caps."],
    ["session turn", "Turns sent to a Session."],
    ["session usage-limit", "Usage-limit recovery."],
    ["session command", "Native slash commands."],
    ["session approval", "What a worker waits on a person for."],
    ["inbox", "What waits for you: approvals, questions and results."],
    ["session interaction", "Record-only questions to a person."],
    ["import", "Find sessions to adopt."],
  ],
  leaves: [
    [
      "session create (--workspace <workspace-id> | --project <project-id>) [--command-id <id>] [--role <worker|orchestrator>] [--connection <connection-id> [--harness <executor-id>] | --harness <executor-id> | --agent <agent-id> | --agent-definition <key> --agent-definition-version <version> --agent-definition-digest <sha256>] [--model <id>] [--effort <low|medium|high|xhigh|max|ultra>] [--base <branch-tag-or-commit> [--branch <maia/name>] | --host-authority [--permission <mode>]] [--cwd <path>] [--title <text> | --name <text>] [--label <key=value>...] [--wake-on-child-settle | --no-wake-on-child-settle] [--tools <groups>] [--mcp <servers>] [--goal <text>] [--dod <line>...] [--check <command>...] [--text <text> | --prompt-stdin | --from-file <path>]",
      0,
      "session.create",
      "Create a Session with optional first text.",
      {
        example:
          "maia --json session create --harness codex-cli --base HEAD --text 'Fix the build'",
        route: ["--project", "--workspace"],
        run: [session, "runSessionCreate"],
      },
    ],
    [
      "session list (--project <project-id> | --all | --all-nodes) [--state <state>[,<state>...]] [--label <key=value>...] [--parent <session-id>] [--attention] [--settled [--idle-for <duration>]] [--snoozed] [--limit <1..100>] [--after <cursor>]",
      0,
      "session.list",
      "List Project, Node or fleet Sessions.",
      {
        example: "maia --json session list --all-nodes --attention",
        route: "--project",
        run: [session, "runSessionList"],
      },
    ],
    [
      "session search <query> [--project <project-id>] [--limit <1..50>] [--after <cursor>]",
      1,
      "session.search",
      "Search Session titles and messages.",
      {
        example: "maia --json session search deploy node",
        route: "--project",
        run: [session, "runSessionSearch"],
      },
    ],
    [
      "session open <session-id>",
      0,
      "session.show",
      "Open a local worktree or print its remote path.",
      {
        example: "maia session open session_1",
        kind: "shortcut",
        route: "<session-id>",
        run: [session, "runSessionOpen"],
      },
    ],
    [
      "session show <session-id>",
      0,
      "session.show",
      "Show one Session.",
      {
        example: "maia --json session show session_1",
        route: "<session-id>",
        run: [session, "runSessionShow"],
      },
    ],
    [
      "session wait <session-id> [--until <state>[,<state>...]] [--activity <activity>[,<activity>...]] [--timeout <duration>]",
      1,
      "session.wait",
      "Wait for state or activity; exit 74 on timeout.",
      {
        example:
          "maia --json session wait session_1 --activity idle,waiting_approval,stopped --timeout 10m",
        route: "<session-id>",
        run: [session, "runSessionWait"],
      },
    ],
    [
      "session fork (<session-id> [--turn <turn-id> [--rerun [--text <text>]]] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["session.fork.preview", "session.fork.confirm"],
      "Fork a Session at a turn into a new Session after a preview.",
      {
        example: "maia --json session fork session_1 --dry-run",
        kind: "two-phase",
        route: "<session-id>",
        run: [fork, "runSessionFork"],
      },
    ],
    [
      "session setup apply (<session-id> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["session.setup.preview", "session.setup.confirm"],
      "Approve the Project's setup script for a Session's worktree.",
      {
        example: "maia --json session setup apply session_1 --dry-run",
        kind: "two-phase",
        route: "<session-id>",
        run: [setup, "runSessionSetupApply"],
      },
    ],
    [
      "session checkpoint list --session <session-id>",
      1,
      "session.checkpoint.list",
      "List a coding Session's file checkpoints, one per turn, oldest first.",
      {
        example: "maia --json session checkpoint list --session session_1",
        route: "--session",
        run: [checkpoint, "runSessionCheckpointList"],
      },
    ],
    [
      "session checkpoint restore (<checkpoint-id> --session <session-id> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      [
        "session.checkpoint.rewind.preview",
        "session.checkpoint.rewind.confirm",
      ],
      "Rewind a coding Session's files to a checkpoint after a preview.",
      {
        example:
          "maia --json session checkpoint restore 3 --session session_1 --dry-run",
        kind: "two-phase",
        route: "--session",
        run: [checkpoint, "runSessionCheckpointRestore"],
      },
    ],
    [
      "session tools show <session-id>",
      0,
      ["session.tools.show", "session.show"],
      "Show a Session's tools: its saved groups or the Node's defaults.",
      {
        kind: "composite",
        route: "<session-id>",
        run: [session, "runSessionToolsShow"],
      },
    ],
    [
      "session tools set (<session-id> [--tools <groups|core|defaults>] [--mcp <servers> | --clear-mcp] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["session.tools.set.preview", "session.tools.set.confirm"],
      "Change the tool set for the next turn.",
      {
        kind: "two-phase",
        route: "<session-id>",
        run: [session, "runSessionToolsSet"],
      },
    ],
    [
      "session command list --session <session-id>",
      1,
      "session.command.list",
      "List the native commands a Session's executor declares, by class.",
      {
        example: "maia --json session command list --session session_1",
        route: "--session",
        run: [command, "runSessionCommandList"],
      },
    ],
    [
      "session command send (<session-id> <command> [--expected-revision <revision>] [--arguments <text>] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["session.command.preview", "session.command.confirm"],
      "Send a declared native command to a Session after a preview.",
      {
        example: "maia --json session command send session_1 compact --dry-run",
        kind: "two-phase",
        route: "<session-id>",
        run: [command, "runSessionCommandSend"],
      },
    ],
    [
      "session placement show --harness <executor-id>",
      1,
      "session.placement.show",
      "Show each Node's placement for an executor; you pick the Node.",
      {
        example: "maia --json session placement show --harness codex-cli",
        run: [session, "runSessionPlacementShow"],
      },
    ],
    [
      "session defaults show (--workspace <workspace-id> | --project <project-id>)",
      1,
      "session.defaults.show",
      "Show the harness and account a Session create here takes by default.",
      {
        example: "maia --json session defaults show",
        route: ["--project", "--workspace"],
        run: [session, "runSessionDefaultsShow"],
      },
    ],
    [
      "session switch (<session-id> [--harness <executor-id>] [--connection <connection-id>] [--model <id>] [--new-session] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["session.switch.preview", "session.switch.confirm"],
      "Switch a Session's harness, account or model.",
      {
        example:
          "maia --json session switch session_1 --connection connection_2 --dry-run",
        kind: "two-phase",
        route: "<session-id>",
        run: [switchSession, "runSessionSwitch"],
      },
    ],
    [
      "session spawn (<session-id> --harness <executor-id> --workspace <workspace-id> [--connection <connection-id>] [--to-node <name>] [--host-authority [--permission <mode>]] [--command-id <id>] [--dry-run | --yes] | --confirm-stdin [--to-node <name>])",
      1,
      ["session.spawn.preview", "session.spawn.confirm"],
      "Spawn a child Session on any Node and executor after a preview.",
      {
        example:
          "maia --json session spawn session_1 --harness codex-cli --workspace workspace_2 --to-node worker-2 --dry-run",
        kind: "two-phase",
        route: "<session-id>",
        run: [session, "runSessionSpawn"],
      },
    ],
    [
      "session reconcile <session-id>",
      1,
      "session.spawn.record",
      "Stop and reconcile an ended Session's descendants.",
      {
        example: "maia --json session reconcile session_1",
        route: "<session-id>",
        run: [session, "runSessionReconcile"],
      },
    ],
    [
      "session browser open <session-id> [--command-id <id>]",
      1,
      "browser.open",
      "Open the Session's headless browser.",
      {
        example:
          "maia --json session browser open session_01 --command-id open-1",
        route: "<session-id>",
        run: [browser, "runSessionBrowserOpen"],
      },
    ],
    [
      "session browser navigate <session-id> <url> [--command-id <id>]",
      1,
      "browser.navigate",
      "Load an http or https URL in the Session's browser.",
      {
        example:
          "maia --json session browser navigate session_01 https://example.com/ --command-id nav-1",
        route: "<session-id>",
        run: [browser, "runSessionBrowserNavigate"],
      },
    ],
    [
      "session browser snapshot <session-id> [--max-bytes <1024..65536>]",
      1,
      "browser.snapshot",
      "Print the page's accessibility tree with element refs.",
      { route: "<session-id>", run: [browser, "runSessionBrowserSnapshot"] },
    ],
    [
      "session browser act <session-id> <click|type|press|select> <ref> [--text <text> [--submit]] [--key <key>] [--value <value>...] [--command-id <id>]",
      1,
      "browser.act",
      "Click, type, press a key or select by element ref.",
      {
        example:
          "maia --json session browser act session_01 click e12 --command-id act-1",
        route: "<session-id>",
        run: [browser, "runSessionBrowserAct"],
      },
    ],
    [
      "session browser screenshot <session-id> [--full-page] [--before <artifact-id>] [--out <path>] [--command-id <id>]",
      1,
      "browser.screenshot",
      "Capture a PNG the Node keeps as the Session's artifact.",
      { route: "<session-id>", run: [browser, "runSessionBrowserScreenshot"] },
    ],
    [
      "session browser close <session-id> [--command-id <id>]",
      1,
      "browser.close",
      "Close the Session's browser.",
      { route: "<session-id>", run: [browser, "runSessionBrowserClose"] },
    ],
    [
      "session browser preview start <session-id> --lease-id <id> [--command-id <id>]",
      1,
      "browser.preview.start",
      "Serve the Project's confirmed dev server on a leased port.",
      {
        example:
          "maia --json session browser preview start session_01 --lease-id port_lease_01",
        route: "<session-id>",
        run: [browser, "runSessionBrowserPreviewStart"],
      },
    ],
    [
      "session browser preview stop <session-id> [--command-id <id>]",
      1,
      "browser.preview.stop",
      "Stop the Session's dev server preview.",
      {
        route: "<session-id>",
        run: [browser, "runSessionBrowserPreviewStop"],
      },
    ],
    [
      "session spawn-caps show",
      1,
      "session.spawn-caps.show",
      "Show the depth, fan-out and concurrency caps of spawned children.",
      {
        example: "maia --json session spawn-caps show --node worker-2",
        run: [spawn, "runSessionSpawnCapsShow"],
      },
    ],
    [
      "session spawn-caps set (--max-depth <1..8> --max-fan-out <1..64> --max-concurrency <1..64> --expected-revision <revision> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["session.spawn-caps.preview", "session.spawn-caps.confirm"],
      "Change the spawn caps of a Node after a preview.",
      {
        example:
          "maia --json session spawn-caps set --max-depth 4 --max-fan-out 8 --max-concurrency 4 --expected-revision 0 --dry-run",
        kind: "two-phase",
        run: [spawn, "runSessionSpawnCapsSet"],
      },
    ],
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
        example:
          "maia --json session unarchive session_1 --expected-revision 4",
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
      [
        "session.background.cancel.preview",
        "session.background.cancel.confirm",
      ],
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
  ],
};
