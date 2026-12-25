import { type Flow, shell } from "./flow.ts";

/** F4: working in a Session. */
export const SESSION: readonly Flow[] = [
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
];
