import { type Flow, shell } from "./flow.ts";

/** F5 to F8: a Project's Sessions, triage, Goals and Agents. */
export const PROJECT: readonly Flow[] = [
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
];
