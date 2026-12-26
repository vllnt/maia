import { type Flow, NATIVE, older, shell } from "./flow.ts";

/** F13 edge states, the states the native shells alone reach, and the older pages. */
export const EDGES: readonly Flow[] = [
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
    // Reads do not change with the width: the tablets skip it (config/playwright.config.ts).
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
