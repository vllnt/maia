/**
 * The user flows that "100% e2e" counts: flows passed / flows registered,
 * per host and viewport
 * (`pnpm --filter @maiaos/web flows:report <playwright-json>`).
 *
 * The list comes from the product, not from the tests: every Route kind in
 * `src/preview-shell/frame/routes/address/address.ts` and every `live` operation in
 * `src/surface/placements.generated.json` sits in at least one flow, and the
 * `userFlow` ids are the owner's review page (F1 sign-in to F13 edge states).
 * `flows.test.ts` holds the rules: each flow has a runnable test tagged
 * `@flow:<id>` or an `UNCOVERED` entry with its reason, and `UNCOVERED`
 * never grows. Removing a flow is a reviewed diff here.
 *
 * A flow names Route kinds, never the URL's shape. The flows named "Older
 * pages" run on `/sessions` and `/updates`, which sit outside the shell's
 * Route, so they name no Route kind.
 */

import type { Route } from "../../src/preview-shell/frame/routes/address/address.ts";

export type RouteKind = Route["kind"];

/**
 * Where the UI runs (D-381): apps/web is the one UI the browser, the
 * desktop shell and the mobile shell all host, from the same export.
 */
export type Host = "browser" | "desktop" | "mobile";

/** The Playwright projects of `playwright.config.ts`, by name. */
export type Viewport = "desktop" | "mobile" | "tablet" | "tablet-landscape";

export type Flow = {
  readonly hosts: readonly Host[];
  readonly id: string;
  /** The live registry operations the flow reads or writes. */
  readonly operations: readonly string[];
  readonly routeKinds: readonly RouteKind[];
  readonly title: string;
  /** The flow on the owner's review page (F1 to F13). */
  readonly userFlow: `F${number}`;
  readonly viewports: readonly Viewport[];
};

type FlowFields = Omit<Flow, "hosts" | "viewports"> &
  Partial<Pick<Flow, "hosts" | "viewports">>;

const EVERY_HOST: readonly Host[] = ["browser", "desktop", "mobile"];
/** A state the native shells alone reach; the shared UI draws it. */
const NATIVE = {
  hosts: ["desktop", "mobile"],
  viewports: ["desktop", "mobile"],
} as const;

/**
 * A flow of the shell: every host, every viewport. A flow the mobile shell
 * hosts includes the phone width (390x844).
 */
const shell = (flow: FlowFields): Flow => ({
  hosts: EVERY_HOST,
  viewports: ["desktop", "tablet-landscape", "tablet", "mobile"],
  ...flow,
});

/** A flow of the older pages: the config runs them at desktop and phone widths. */
const older = (flow: Omit<FlowFields, "routeKinds">): Flow => ({
  hosts: EVERY_HOST,
  routeKinds: [],
  viewports: ["desktop", "mobile"],
  ...flow,
  title: `Older pages: ${flow.title}`,
});

export const FLOWS: readonly Flow[] = [
  // F1 Sign in and onboarding
  shell({
    // The native shells sign in through their own bridge, never a paste.
    hosts: ["browser"],
    id: "sign-in-paste",
    operations: ["node.status"],
    routeKinds: ["workspace"],
    title: "Sign in by pasting the printed code or link, and sign out",
    userFlow: "F1",
  }),
  shell({
    id: "signed-out",
    operations: [],
    routeKinds: ["workspace", "project", "goals", "agents", "routines"],
    title:
      "A window no Node signed in shows the sign-in prompt and no Node data",
    userFlow: "F1",
  }),
  shell({
    id: "onboarding",
    operations: [
      "connection.detect",
      "connection.system.confirm",
      "connection.system.preview",
      "discovery.sessions.list",
      "harness.installed.list",
      "node.remote.list",
      "project.list",
      "project.register",
      "session.adopt.confirm",
      "session.adopt.preview",
    ],
    routeKinds: ["workspace"],
    title:
      "Onboarding: connect executors, import Sessions, register Projects, pick machines",
    userFlow: "F1",
  }),
  shell({
    id: "cli-setup",
    operations: [
      "connection.create",
      "connection.gateway.create",
      "connection.login.start",
      "harness.install.confirm",
      "harness.install.preview",
      "harness.update.confirm",
      "harness.update.preview",
    ],
    routeKinds: ["settings"],
    title:
      "Install or update a coding CLI from Settings, sign a new Codex account in with a device code, and add a gateway account by its key's variable",
    userFlow: "F1",
  }),
  shell({
    id: "machine-update",
    operations: [
      "node.remote.list",
      "node.status",
      "node.update.apply.confirm",
      "node.update.apply.preview",
      "session.placement.show",
    ],
    routeKinds: ["settings"],
    title: "A machine's detail page, and updating that machine's Node",
    userFlow: "F1",
  }),
  shell({
    // A browser tab reaches the one Node that served it; the desktop shell reaches every Node its Node registered.
    hosts: ["desktop"],
    id: "node-switch",
    operations: [
      "node.remote.list",
      "session.create",
      "session.list",
      "session.placement.show",
      "session.start",
      "turn.send",
    ],
    routeKinds: ["workspace", "new", "new-session", "session"],
    title:
      "Switch the shell to another Node, read its Sessions, start one on it, and see an unreachable Node",
    userFlow: "F1",
    // The rail and New Session hold the field at every width: desktop and the phone width run it (playwright.config.ts).
    viewports: ["desktop", "mobile"],
  }),
  shell({
    // The desktop shell alone holds a native update to apply.
    hosts: ["desktop"],
    id: "shell-update",
    operations: ["node.update.status"],
    routeKinds: ["project"],
    title:
      "The update card: a ready update, a restart a working Session would interrupt, Update when idle, a failed install and Later",
    userFlow: "F1",
  }),
  // F2 Find your way
  shell({
    id: "frame",
    operations: [
      "agents.list",
      "container.index.list",
      "node.status",
      "project.list",
      "workspace.list",
    ],
    routeKinds: ["workspace", "project", "agent"],
    title: "The frame: sidebar, Projects tree, top bar, dividers and drawers",
    userFlow: "F2",
  }),
  shell({
    id: "workspace-switch",
    operations: ["container.index.list", "workspace.list"],
    routeKinds: ["workspace"],
    title: "The Workspace switcher names the Workspace and switches to another",
    userFlow: "F2",
  }),
  shell({
    id: "launcher",
    operations: [
      "agents.list",
      "project.list",
      "session.list",
      "session.search",
    ],
    routeKinds: ["workspace", "project", "session", "agent"],
    title:
      "The Cmd+K launcher searches and jumps to a Project, Session or Agent",
    userFlow: "F2",
  }),
  shell({
    id: "shortcuts",
    operations: [],
    routeKinds: ["inbox", "goals", "agents", "routines"],
    title: "Keyboard shortcuts open the Workspace pages",
    userFlow: "F2",
  }),
  shell({
    id: "workspace-home",
    operations: ["session.list"],
    routeKinds: ["workspace"],
    title: "Workspace Home lists every Session across the Projects",
    userFlow: "F2",
  }),
  // F3 Start a Session
  shell({
    id: "session-new",
    operations: [
      "connection.models.list",
      "session.create",
      "session.placement.show",
      "session.show",
      "session.start",
      "turn.send",
      "workspace.list",
    ],
    routeKinds: ["new", "new-loose", "new-session"],
    title:
      "New Session: pick a Project, type the first prompt, land in the Session",
    userFlow: "F3",
  }),
  shell({
    id: "session-picker",
    operations: [
      "connection.detect",
      "connection.list",
      "connection.models.list",
      "mcp.servers.list",
      "node.remote.list",
    ],
    routeKinds: ["new-session", "new-loose"],
    title:
      "New Session's picker: executor, model, effort, permission, run in, worktree, tools and MCP servers",
    userFlow: "F3",
  }),
  shell({
    id: "mentions",
    operations: ["project.list"],
    routeKinds: ["project"],
    title: "Mentions in the composer insert a pick",
    userFlow: "F3",
  }),
  // F4 Work in a Session
  shell({
    id: "session-transcript",
    operations: [
      "session.history.read",
      "session.history.search",
      "session.show",
      "turn.queue.list",
      "turn.show",
    ],
    routeKinds: ["session", "loose-session"],
    title:
      "A Session's transcript: turns, replies, tool calls and the back link",
    userFlow: "F4",
  }),
  shell({
    id: "session-html-preview",
    operations: ["session.history.read"],
    routeKinds: ["session"],
    title:
      "HTML an agent writes runs live in a sandboxed frame that reaches nothing of the app",
    userFlow: "F4",
  }),
  shell({
    id: "session-send",
    operations: [
      "turn.attachment.policy",
      "turn.attachment.read",
      "turn.queue.list",
      "turn.send",
    ],
    routeKinds: ["session"],
    title:
      "The composer sends a turn; a refused send keeps its words and retries",
    userFlow: "F4",
  }),
  shell({
    id: "session-queue",
    operations: [
      "turn.cancel",
      "turn.queue.edit",
      "turn.queue.list",
      "turn.queue.promote",
      "turn.show",
    ],
    routeKinds: ["session"],
    title:
      "A message queued behind the running turn is edited, sent now or removed",
    userFlow: "F4",
  }),
  shell({
    id: "session-resume-on-send",
    operations: ["turn.send"],
    routeKinds: ["session"],
    title: "A message to a stopped Session resumes it and runs, with no error",
    userFlow: "F4",
  }),
  shell({
    id: "session-usage-limit",
    operations: ["session.usage-limit.set"],
    routeKinds: ["session"],
    title: "A Session snoozes its usage-limit notice and resumes at reset",
    userFlow: "F4",
  }),
  shell({
    id: "session-question",
    operations: ["approval.show"],
    routeKinds: ["session", "project"],
    title:
      "A Session that asks a person shows the question and sits under Needs you",
    userFlow: "F4",
  }),
  shell({
    id: "session-answer",
    operations: ["approval.list", "approval.respond", "approval.show"],
    routeKinds: ["session"],
    title: "A person answers a Session's question",
    userFlow: "F4",
  }),
  shell({
    id: "session-failed",
    operations: ["session.show"],
    routeKinds: ["session", "workspace"],
    title:
      "A failed Session says why, and Retry opens it with a retry in the composer",
    userFlow: "F4",
  }),
  shell({
    id: "session-interrupt",
    operations: ["turn.interrupt"],
    routeKinds: ["session"],
    title: "A person interrupts a running turn",
    userFlow: "F4",
  }),
  shell({
    id: "session-chips",
    operations: ["goal.set", "goal.show", "goal.update"],
    routeKinds: ["session"],
    title:
      "The chips over a Session's composer: the goal set and edited in place, the queue and a question a tap away",
    userFlow: "F4",
  }),
  shell({
    id: "session-pause",
    operations: [
      "goal.show",
      "goal.transition",
      "session.pause.confirm",
      "session.pause.preview",
      "session.resume",
    ],
    routeKinds: ["session"],
    title:
      "A person pauses a Session through one confirm, sees its state and resumes it",
    userFlow: "F4",
  }),
  shell({
    id: "session-fork-switch",
    operations: [
      "receipt.get",
      "session.fork.confirm",
      "session.fork.preview",
      "session.settings.set",
      "session.switch.confirm",
      "session.switch.preview",
    ],
    routeKinds: ["session"],
    title:
      "Fork a Session, switch a started Session's executor, or change its model from its next turn",
    userFlow: "F4",
  }),
  shell({
    id: "session-commands",
    operations: [
      "session.command.confirm",
      "session.command.list",
      "session.command.preview",
    ],
    routeKinds: ["session"],
    title:
      "The composer runs a Session executor's commands: one that changes the Session asks first, a refused one says what to do instead",
    userFlow: "F4",
  }),
  shell({
    id: "session-panes",
    operations: [],
    routeKinds: ["project", "session"],
    title: "The right panel's + opens each pane",
    userFlow: "F4",
  }),
  shell({
    id: "dock",
    operations: [],
    routeKinds: ["session"],
    title: "Navigate, close and dismiss dock tabs with the keyboard",
    userFlow: "F4",
  }),
  shell({
    id: "session-terminal",
    operations: ["terminal.list", "terminal.read", "terminal.show"],
    routeKinds: ["project", "session"],
    title:
      "The Terminal pane shows a Session's terminal and moves between panels",
    userFlow: "F4",
  }),
  shell({
    id: "terminal-input",
    operations: [
      "terminal.controller.acquire",
      "terminal.controller.release",
      "terminal.controller.request",
      "terminal.input.write",
    ],
    routeKinds: ["session"],
    title: "A person takes control of a terminal and types into it",
    userFlow: "F4",
  }),
  shell({
    id: "review-changes",
    operations: ["session.diff"],
    routeKinds: ["session"],
    title: "Review: the Changes pane, its files and diffs, and chat file links",
    userFlow: "F4",
  }),
  shell({
    id: "review-comments",
    operations: ["session.diff", "turn.send"],
    routeKinds: ["session"],
    title: "Review: comments on picked lines go to the Session as one message",
    userFlow: "F4",
  }),
  shell({
    id: "session-tab",
    operations: [
      "pr.status",
      "session.create",
      "session.diff",
      "session.git.ship.confirm",
      "session.git.ship.preview",
      "session.git.status",
      "session.list",
      "session.placement.show",
      "session.show",
    ],
    routeKinds: ["session"],
    title:
      "The Session tab shows a Session's Node, branch, changes, pull requests and sub-sessions, ships its work after a preview, and Mod+Shift+S or the launcher toggles it",
    userFlow: "F4",
  }),
  shell({
    id: "background-jobs",
    operations: [
      "session.background.cancel.confirm",
      "session.background.cancel.preview",
      "session.background.list",
      "session.create",
      "session.list",
      "session.show",
    ],
    routeKinds: ["project", "session"],
    title:
      "A working Session's row counts its running background jobs, and the Session tab lists them and stops one after a confirmation",
    userFlow: "F4",
  }),
  shell({
    id: "session-card",
    operations: ["pr.status", "session.create", "session.list"],
    routeKinds: ["project"],
    title:
      "A Session's card shows its status, Project, harness, activity and pull requests on hover, focus or a long press",
    userFlow: "F5",
  }),
  shell({
    id: "review-pull-request",
    operations: [
      "connection.github.show",
      "pr.link",
      "pr.merge.confirm",
      "pr.merge.preview",
      "pr.status",
      "pr.unlink",
      "pr.watch",
    ],
    routeKinds: ["session", "project"],
    title:
      "Review: link, read, watch and unlink a pull request, and group Sessions by branch",
    userFlow: "F4",
  }),
  // F5 Run a Project's Sessions
  shell({
    id: "new-project",
    operations: ["container.index.list", "project.list", "project.register"],
    routeKinds: ["workspace", "project"],
    title:
      "New Project from the sidebar: a repository's folder, its preview, one press to add",
    userFlow: "F5",
  }),
  shell({
    id: "found-projects",
    operations: ["project.discover", "project.register"],
    routeKinds: ["workspace", "project", "settings"],
    title:
      "The repositories the Node found: search, tick, one press adds each as a Project",
    userFlow: "F5",
  }),
  shell({
    id: "github-projects",
    operations: [
      "project.discover",
      "project.register",
      "source-control.repositories.list",
    ],
    routeKinds: ["workspace", "project", "settings"],
    title:
      "New Project from GitHub: search the repositories gh reaches, one press adds the checkout on this machine",
    userFlow: "F5",
  }),
  shell({
    id: "project-home",
    operations: [
      "agents.list",
      "board.task.list",
      "routine.list",
      "session.list",
      "turn.show",
    ],
    routeKinds: ["project", "session"],
    title:
      "A Project: its chat, and Home with its Sessions, Agents and Routines",
    userFlow: "F5",
  }),
  shell({
    id: "session-list-marks",
    operations: ["goal.set", "session.list", "session.start", "turn.send"],
    routeKinds: ["project"],
    title:
      "A listed Session marks its open goal and counts its working sub-agents",
    userFlow: "F5",
  }),
  shell({
    id: "project-settings",
    operations: [
      "context.show",
      "project.guard.show",
      "project.instructions.show",
      "project.knowledge.list",
    ],
    routeKinds: ["project"],
    title: "A Project's Settings tab: instructions, guard and knowledge",
    userFlow: "F5",
  }),
  shell({
    id: "project-settings-change",
    operations: [
      "project.instructions.change.confirm",
      "project.instructions.change.preview",
      "project.knowledge.remove.confirm",
      "project.knowledge.remove.preview",
    ],
    routeKinds: ["project"],
    title: "Change a Project's instructions or remove its knowledge",
    userFlow: "F5",
  }),
  shell({
    id: "project-links",
    operations: [
      "project.links.change.confirm",
      "project.links.change.preview",
      "project.links.list",
    ],
    routeKinds: ["project"],
    title:
      "Link a repository or a folder on a machine to a Project, and unlink it",
    userFlow: "F5",
  }),
  shell({
    id: "project-github",
    operations: [
      "workspace.code-host.access.show",
      "workspace.code-host.issues.list",
      "workspace.code-host.pull-requests.list",
    ],
    routeKinds: ["project"],
    title:
      "A Project's GitHub tab: the repository's pull requests and issues, the access state and its fix",
    userFlow: "F5",
  }),
  shell({
    id: "project-page",
    operations: [
      "project.page.archive",
      "project.page.create",
      "project.page.history",
      "project.page.list",
      "project.page.move",
      "project.page.patch",
      "project.page.restore",
      "project.page.show",
    ],
    routeKinds: ["project"],
    title:
      "A Project's Home with its page tabs: the Home first, pages people and agents add, rename, reorder, archive with Undo and restore, updated without a reload",
    userFlow: "F5",
  }),
  shell({
    id: "lists-paging",
    operations: [
      "agents.list",
      "board.task.list",
      "routine.list",
      "session.list",
    ],
    routeKinds: ["project", "session", "agents", "routines", "goals"],
    title: "Lists past one page list and count every item once",
    userFlow: "F5",
  }),
  // F6 Triage
  shell({
    id: "inbox",
    operations: [
      "approval.show",
      "inbox.list",
      "inbox.respond",
      "inbox.settle",
      "inbox.show",
      "inbox.snooze",
      "session.list",
    ],
    routeKinds: ["inbox"],
    title:
      "The Inbox lists what waits for a person, the bell counts it, and Done and Snooze change an item",
    userFlow: "F6",
  }),
  shell({
    hosts: ["browser", "desktop"],
    id: "secret-answer",
    operations: ["inbox.list", "secret.set.confirm", "secret.set.preview"],
    routeKinds: ["inbox", "session"],
    title:
      "A Session's request for a secret: the Desktop app sets it in a masked field and shows the receipt, a browser names the CLI command",
    userFlow: "F6",
    viewports: ["desktop", "mobile"],
  }),
  shell({
    id: "session-row-actions",
    operations: [
      "session.archive",
      "session.pin",
      "session.rename",
      "session.show",
      "session.unarchive",
    ],
    routeKinds: ["project", "session"],
    title:
      "Rename, pin, archive and restore a Session from its row, and rename it from its header",
    userFlow: "F6",
  }),
  shell({
    id: "session-triage",
    operations: [
      "session.list",
      "session.read.mark",
      "session.show",
      "session.snooze.clear",
      "session.snooze.set",
    ],
    routeKinds: ["project", "session"],
    title:
      "A Session reads bold until a person opens it, and Snooze hides it until its time; every client follows the Node",
    userFlow: "F6",
  }),
  // F7 Goals
  shell({
    id: "goals",
    operations: ["board.task.list", "board.task.show"],
    routeKinds: ["goals", "goal"],
    title: "Goals as a list and a board, a goal's drawer and its own page",
    userFlow: "F7",
  }),
  shell({
    id: "goal-change",
    operations: [
      "board.task.assign",
      "board.task.cancel",
      "board.task.claim",
      "board.task.create",
      "board.task.release",
      "board.task.reopen",
    ],
    routeKinds: ["goals", "goal"],
    title: "Create, assign, claim, release, cancel and reopen a goal",
    userFlow: "F7",
  }),
  shell({
    id: "task-board",
    operations: ["board.task.create", "board.task.show", "board.task.update"],
    routeKinds: ["goals", "goal"],
    title:
      "Tasks by key: cycle List, Board and Triage, create, set priority, accept and edit with its activity",
    userFlow: "F7",
  }),
  // F8 Agents
  shell({
    id: "agents",
    operations: ["agents.list", "agents.show", "context.show"],
    routeKinds: ["agents", "agent"],
    title: "Agents: the list, an Agent's chat, its settings and its Sessions",
    userFlow: "F8",
  }),
  shell({
    id: "agent-change",
    operations: ["agents.change.confirm", "agents.change.preview"],
    routeKinds: ["agent"],
    title: "Change an Agent's configuration",
    userFlow: "F8",
  }),
  // F9 Routines
  shell({
    id: "routines",
    operations: ["routine.list", "routine.runs", "routine.show"],
    routeKinds: ["routines", "routine"],
    title: "Routines: active and paused, their last run, and a Routine's page",
    userFlow: "F9",
  }),
  shell({
    id: "routine-create",
    operations: [
      "routine.create.confirm",
      "routine.create.preview",
      "routine.show",
    ],
    routeKinds: ["project", "project-routine"],
    title: "New Routine on a Project's Home previews, confirms and opens it",
    userFlow: "F9",
  }),
  shell({
    id: "routine-control",
    operations: [
      "routine.disable.confirm",
      "routine.disable.preview",
      "routine.pause",
      "routine.resume",
      "routine.run.confirm",
      "routine.run.preview",
    ],
    routeKinds: ["routine", "project-routine"],
    title: "Pause, resume, run now and disable a Routine",
    userFlow: "F9",
  }),
  // F10 Usage and stats, F11 Settings, F12 Customise
  shell({
    id: "settings-sections",
    operations: [
      "agents.list",
      "connection.detect",
      "connection.list",
      "context.show",
      "harness.installed.list",
      "node.pairing.show",
      "node.reach.show",
      "node.remote.list",
      "node.status",
      "node.update.check",
      "node.update.policy.get",
      "project.instructions.show",
      "session.events.list",
      "session.placement.show",
      "skills.sync.show",
      "webhooks.list",
    ],
    routeKinds: ["settings"],
    title:
      "Every Settings section renders from the Node's reads, and the sidebar lists them",
    userFlow: "F11",
  }),
  shell({
    id: "open-in-editor",
    operations: ["editor.list", "editor.open"],
    routeKinds: ["session"],
    title:
      "Open a Session's worktree, or one changed file, in an editor on the Node's machine",
    userFlow: "F4",
  }),
  shell({
    id: "source-control",
    operations: ["source-control.status", "workspace.code-host.access.show"],
    routeKinds: ["settings", "project"],
    title:
      "Source control: each provider's CLI and sign-in in Settings, and a Project's own binding with a link to fix it",
    userFlow: "F11",
  }),
  shell({
    id: "webhooks-change",
    operations: [
      "webhooks.change.confirm",
      "webhooks.change.preview",
      "webhooks.list",
    ],
    routeKinds: ["settings"],
    title: "Add or change a webhook through preview and confirmation",
    userFlow: "F11",
  }),
  shell({
    id: "skills-sync",
    operations: [
      "agents.change.preview",
      "skills.sync.confirm",
      "skills.sync.preview",
    ],
    routeKinds: ["settings"],
    title: "Sync Skills to the executors through preview and confirmation",
    userFlow: "F11",
  }),
  shell({
    id: "usage-stats",
    operations: [
      "connection.usage.show",
      "session.events.list",
      "session.history.read",
    ],
    routeKinds: ["settings", "session"],
    title: "Token and tool-call usage from the top bar down to one turn",
    userFlow: "F10",
  }),
  shell({
    id: "customise",
    operations: [],
    routeKinds: ["workspace", "project"],
    title: "Customise the theme, the sidebar and the widgets on a page",
    userFlow: "F12",
  }),
  // F13 Edge states
  shell({
    id: "not-found",
    operations: [],
    routeKinds: [
      "workspace",
      "project",
      "session",
      "agent",
      "routine",
      "goal",
      "settings",
    ],
    title:
      "An address the Node holds nothing for shows Nothing here and the way home",
    userFlow: "F13",
  }),
  shell({
    id: "loading-and-errors",
    operations: ["session.history.read"],
    routeKinds: ["project", "agents", "goals", "routines", "session"],
    title:
      "A skeleton while the Node has not answered, and Try again when it fails",
    userFlow: "F13",
  }),
  shell({
    id: "layout-every-page",
    operations: [],
    routeKinds: [
      "workspace",
      "project",
      "session",
      "new",
      "new-session",
      "goals",
      "goal",
      "agents",
      "agent",
      "routines",
      "routine",
      "inbox",
      "settings",
    ],
    title: "Every page keeps its layout and passes axe in both themes",
    userFlow: "F13",
  }),
  shell({
    id: "latency",
    operations: [],
    routeKinds: ["workspace", "session", "project"],
    title:
      "A page left open asks the Node a bounded number of reads and meets no 429",
    userFlow: "F13",
    // Reads do not change with the width: the tablets skip it (playwright.config.ts).
    viewports: ["desktop", "mobile"],
  }),
  // States the native shells alone reach (D-381): the shared UI draws them.
  shell({
    ...NATIVE,
    id: "host-node-starting",
    operations: ["node.status"],
    routeKinds: ["workspace"],
    title:
      "The shell's Node is starting: the UI waits, then opens the Workspace",
    userFlow: "F13",
  }),
  shell({
    ...NATIVE,
    id: "host-node-failed",
    operations: [],
    routeKinds: [],
    title:
      "The shell could not set up or start its Node: one sentence, Try again and Copy details, no command",
    userFlow: "F13",
  }),
  shell({
    ...NATIVE,
    id: "host-sheet-declined",
    operations: [],
    routeKinds: [],
    title:
      "A person declines the shell's native confirmation sheet: nothing is written",
    userFlow: "F13",
  }),
  shell({
    ...NATIVE,
    id: "host-permission-refused",
    operations: [],
    routeKinds: [],
    title: "The OS refuses a permission the shell asked for: the UI says so",
    userFlow: "F13",
  }),
  // The older pages (`/sessions`, `/updates`)
  older({
    id: "older-sessions",
    operations: ["session.list", "session.show", "turn.queue.list"],
    title: "the Sessions panes: the tree, Threads, the right pane and Details",
    userFlow: "F4",
  }),
  older({
    id: "older-session-manage",
    operations: ["session.archive", "session.rename", "session.stop"],
    title: "rename, stop and archive a Session",
    userFlow: "F4",
  }),
  older({
    id: "older-steer-queue",
    operations: ["turn.send", "turn.steer.confirm", "turn.steer.preview"],
    title: "queue or steer a running turn",
    userFlow: "F4",
  }),
  older({
    id: "older-new-session",
    operations: [
      "session.create",
      "session.start",
      "turn.send",
      "workspace.list",
    ],
    title: "New Session starts a Session with its first message",
    userFlow: "F3",
  }),
  older({
    id: "older-session-goal",
    operations: ["goal.set", "goal.show", "goal.update"],
    title:
      "a Session starts with a goal and a checked definition of done, which Details edits as the next version",
    userFlow: "F4",
  }),
  older({
    id: "older-updates",
    operations: [
      "node.update.check",
      "node.update.pause",
      "node.update.policy.get",
      "node.update.policy.set",
      "node.update.resume",
      "node.update.rollback.confirm",
      "node.update.rollback.preview",
      "node.update.show",
    ],
    title: "Updates: version, policy, pause and resume, rollback",
    userFlow: "F11",
  }),
  older({
    id: "older-usage",
    operations: ["connection.list", "connection.usage.show"],
    title: "the usage meters per account",
    userFlow: "F10",
  }),
];

/**
 * Flows with no runnable test yet, each with its reason. A flow leaves when
 * a test tagged with it runs; `flows.test.ts` fails on an entry whose flow
 * has a runnable test and on a list that grew.
 */
export const UNCOVERED: Readonly<Record<string, string>> = {
  ["agent-change"]: "No spec changes an Agent's configuration yet.",
  ["customise"]: "No spec opens Customise yet.",
  ["goal-change"]:
    "goals.spec focuses the New goal line but creates, assigns, claims or reopens no goal.",
  ["host-node-starting"]: "host seam DW5 pending",
  ["host-permission-refused"]: "host seam DW5 pending",
  ["host-sheet-declined"]: "host seam DW5 pending",
  ["machine-update"]:
    "settings.spec renders the Machines section; no spec opens a machine or updates its Node.",
  ["project-settings-change"]:
    "No spec changes a Project's instructions or removes its knowledge.",
  ["review-changes"]:
    "No spec yet: it needs a seeded Session with a worktree and a diff.",
  ["review-comments"]:
    "No spec yet: it needs a seeded Session with a worktree and a diff.",
  ["routine-control"]:
    "No spec pauses, resumes, runs or disables a Routine yet.",
  ["skills-sync"]: "No spec syncs Skills yet.",
  ["terminal-input"]:
    "dock.spec moves the Terminal pane but takes no control and types nothing.",
  ["usage-stats"]:
    "usage.spec covers the older pages' meters; no shell spec reads the usage stats.",
  ["webhooks-change"]: "No spec adds or changes a webhook yet.",
};
