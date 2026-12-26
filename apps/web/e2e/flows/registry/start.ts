import { type Flow, shell } from "./flow.ts";

/** F1 to F3: sign in and onboarding, finding your way, and starting a Session. */
export const START: readonly Flow[] = [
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
    // The rail and New Session hold the field at every width: desktop and the phone width run it (config/playwright.config.ts).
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
];
