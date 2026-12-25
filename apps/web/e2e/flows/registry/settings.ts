import { type Flow, shell } from "./flow.ts";

/** F9 to F12: Routines, usage and stats, Settings and Customise. */
export const SETTINGS: readonly Flow[] = [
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
];
