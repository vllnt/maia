import type { TreeFragment } from "../../command-tree/row/index.js";

import { SESSION_LIFECYCLE_LEAVES, SESSION_TURN_LEAVES } from "./tree/index.js";

const session = () => import("../index.js");
const fork = () => import("../fork/index.js");
const setup = () => import("../setup/index.js");
const switchSession = () => import("../switch/index.js");
const spawn = () => import("../spawn/index.js");
const command = () => import("../command/index.js");
const browser = () => import("../browser/index.js");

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
    ...SESSION_LIFECYCLE_LEAVES,
    ...SESSION_TURN_LEAVES,
  ],
};
