import type { PreviewData, SessionRow } from "../..";
import { agentsOf, type Route } from "../../frame";
import { SECTIONS } from "../../settings";
import { type CommandId, commandOf, TOOL_IDS } from "../../topbar";

import type { SessionFacets } from "./filters";
import type { LauncherItem, LauncherKind, LauncherTarget } from "./rank";

type ItemInput = Omit<LauncherItem, "keywords" | "shortcut"> &
  Partial<Pick<LauncherItem, "keywords" | "shortcut">>;

const item = ({
  keywords = [],
  shortcut = [],
  ...rest
}: ItemInput): LauncherItem => ({
  keywords,
  shortcut,
  ...rest,
});

const go = (route: Route): LauncherTarget => ({ kind: "go", route });

/** A Session's facets for the typed filters: its status, Agent, machine and where it sits. */
const facetsOf = (session: SessionRow, project?: string): SessionFacets => ({
  status: session.status,
  ...(session.agent === undefined ? {} : { agent: session.agent.name }),
  ...(session.machine === undefined ? {} : { machine: session.machine.name }),
  ...(project === undefined ? {} : { project }),
});

/** A Project's chat with its Home panel (titled by its name alone), or with its Settings panel. */
const PAGES = [
  ["home", (name: string) => name],
  ["settings", (name: string) => `${name} settings`],
] as const;

const projectItemsOf = (data: PreviewData, workspaceId: string) =>
  data.projects.flatMap((project) =>
    PAGES.map(([view, titleOf]) =>
      item({
        id: `project:${project.id}:${view}`,
        keywords: [project.name, "go to"],
        kind: "project",
        target: go({
          kind: "project",
          projectId: project.id,
          view,
          workspaceId,
        }),
        title: titleOf(project.name),
      }),
    ),
  );

const projectSessionItemsOf = (data: PreviewData, workspaceId: string) =>
  data.projects.flatMap((project) =>
    project.sessions.map((session) =>
      item({
        facets: facetsOf(session, project.name),
        id: `session:${session.id}`,
        keywords: [session.statusLine],
        kind: "session",
        subtitle: project.name,
        target: go({
          kind: "session",
          projectId: project.id,
          sessionId: session.id,
          workspaceId,
        }),
        title: session.title,
      }),
    ),
  );

const looseSessionItemsOf = (data: PreviewData, workspaceId: string) =>
  (data.looseSessions ?? []).map((session) =>
    item({
      facets: facetsOf(session),
      id: `session:${session.id}`,
      keywords: [session.statusLine],
      kind: "session",
      subtitle: "No Project",
      target: go({ kind: "loose-session", sessionId: session.id, workspaceId }),
      title: session.title,
    }),
  );

const agentSessionItemsOf = (data: PreviewData, workspaceId: string) =>
  agentsOf(data).flatMap((agent) =>
    (data.agentSessions?.[agent.id] ?? []).map((session) =>
      item({
        facets: { ...facetsOf(session), agent: agent.name },
        id: `session:${session.id}`,
        keywords: [session.statusLine],
        kind: "session",
        subtitle: agent.name,
        target: go({
          agentId: agent.id,
          kind: "agent",
          sessionId: session.id,
          workspaceId,
        }),
        title: session.title,
      }),
    ),
  );

const agentItemsOf = (data: PreviewData, workspaceId: string) =>
  agentsOf(data).map((agent) =>
    item({
      id: `agent:${agent.id}`,
      keywords: [agent.name, "chat", "bot"],
      kind: "agent",
      target: go({ agentId: agent.id, kind: "agent", workspaceId }),
      title: `Chat with ${agent.name}`,
    }),
  );

const routineItemsOf = (data: PreviewData, workspaceId: string) =>
  (data.routines ?? []).map((routine) =>
    item({
      id: `routine:${routine.id}`,
      keywords: [routine.state],
      kind: "routine",
      subtitle: routine.schedule.summary,
      target: go({ kind: "routine", routineId: routine.id, workspaceId }),
      title: routine.name,
    }),
  );

/**
 * The Workspace's own pages, as the rail lists them (its goals are an
 * action below), and each Settings section, so "rout" finds Routines and
 * "theme" finds Appearance. A section's description finds it too.
 */
const pageItemsOf = (workspaceId: string) => [
  ...(
    [
      ["inbox", "go-inbox", ["needs you", "questions", "approvals"]],
      ["agents", "go-agents", ["teammates", "bots"]],
      ["routines", "go-routines", ["schedules", "automations"]],
    ] as const
  ).map(([kind, command, keywords]) =>
    commandItem({
      command,
      id: `page:${kind}`,
      keywords,
      kind: "page",
      target: go({ kind, workspaceId }),
    }),
  ),
  ...SECTIONS.map(({ description, id, title }) =>
    item({
      id: `page:settings:${id}`,
      keywords: [description, "settings"],
      kind: "page",
      subtitle: "Settings",
      target: go({ kind: "settings", section: id }),
      title,
    }),
  ),
];

const workspaceItemsOf = (data: PreviewData, workspaceId: string) =>
  (data.workspaces ?? [])
    .filter(({ id }) => id !== workspaceId)
    .map((workspace) =>
      item({
        id: `action:workspace:${workspace.id}`,
        keywords: ["org"],
        kind: "action",
        target: go({ kind: "workspace", workspaceId: workspace.id }),
        title: `Switch Workspace to ${workspace.name}`,
      }),
    );

/**
 * A row that answers a table command, named and keyed by the table, so the
 * launcher, the shortcut sheet and a shell's native menus name it alike. It
 * runs the command unless `target` says what the row does instead.
 */
const commandItem = ({
  command,
  id,
  keywords,
  kind = "action",
  target = { command, kind: "command" },
}: {
  readonly command: CommandId;
  readonly id: string;
  readonly keywords: readonly string[];
  readonly kind?: LauncherKind;
  readonly target?: LauncherTarget;
}): LauncherItem =>
  item({
    command,
    id,
    keywords,
    kind,
    shortcut: commandOf(command).keys,
    target,
    title: commandOf(command).label,
  });

const goalItemsOf = (workspaceId: string) => [
  commandItem({
    command: "new-goal",
    id: "action:new-goal",
    keywords: ["create", "task"],
  }),
  commandItem({
    command: "go-goals",
    id: "action:goals",
    keywords: ["org", "tasks", "board", "workspace"],
    target: go({ kind: "goals", workspaceId }),
  }),
];

/** Settings, the panel, the theme, the shortcut sheet and About: the same everywhere. */
const viewItems = [
  commandItem({
    command: "settings",
    id: "action:settings",
    keywords: ["preferences", "account", "open"],
  }),
  commandItem({
    command: "toggle-rail",
    id: "action:toggle-rail",
    keywords: ["show", "hide", "sidebar"],
  }),
  commandItem({
    command: "toggle-panel",
    id: "action:toggle-panel",
    keywords: ["show", "hide"],
  }),
  commandItem({
    command: "toggle-bottom",
    id: "action:toggle-bottom",
    keywords: ["show", "hide", "terminal"],
  }),
  commandItem({
    command: "toggle-session",
    id: "action:toggle-session",
    keywords: ["show", "hide", "branch", "lineage", "node", "pull request"],
  }),
  commandItem({
    command: "open-in-editor",
    id: "action:open-in-editor",
    keywords: ["editor", "code", "worktree", "folder"],
  }),
  commandItem({
    command: "toggle-maximize",
    id: "action:toggle-maximize",
    keywords: ["full", "expand", "restore", "panel"],
  }),
  // The tools: each opens or focuses its Session pane.
  ...TOOL_IDS.map((command) =>
    commandItem({
      command,
      id: `action:${command}`,
      keywords: ["open", "pane", "tool"],
    }),
  ),
  item({
    id: "action:customise",
    keywords: ["customize", "appearance", "layout", "sidebar", "widgets"],
    kind: "action",
    target: { kind: "customise" },
    title: "Customise the interface",
  }),
  item({
    id: "action:toggle-theme",
    keywords: ["dark", "light", "appearance"],
    kind: "action",
    target: { kind: "toggle-theme" },
    title: "Toggle theme",
  }),
  commandItem({
    command: "shortcuts",
    id: "action:shortcuts",
    keywords: ["keys", "help", "show"],
  }),
  commandItem({
    command: "about",
    id: "action:about",
    keywords: ["version", "channel", "help"],
  }),
];

/**
 * Where the page goes: the next that needs the person, Back and Forward.
 * The focus moves (the chat, the panel, the Projects, the terminal) have no
 * row: the launcher hands focus back as it closes, so they keep their keys
 * and a shell's native menus.
 */
const MOVE_ITEMS = (
  [
    ["go-needs-you", ["next", "waiting", "attention"]],
    ["go-back", ["history", "previous"]],
    ["go-forward", ["history", "next"]],
  ] as const
).map(([command, keywords]) =>
  commandItem({ command, id: `action:${command}`, keywords }),
);

const actionItemsOf = (data: PreviewData, workspaceId: string) => [
  commandItem({
    command: "new-session",
    id: "action:new-session",
    keywords: ["start", "create"],
    target: { kind: "pick-project" },
  }),
  commandItem({
    command: "new-loose-session",
    id: "action:new-loose",
    keywords: ["scratch", "no project", "start", "without"],
  }),
  ...goalItemsOf(workspaceId),
  ...MOVE_ITEMS,
  commandItem({
    command: "new-agent",
    id: "action:new-agent",
    keywords: ["create", "add"],
  }),
  commandItem({
    command: "new-routine",
    id: "action:new-routine",
    keywords: ["create", "schedule", "add"],
  }),
  ...workspaceItemsOf(data, workspaceId),
  ...viewItems,
];

/** Every item the launcher lists in one Workspace. */
export const launcherItemsOf = (
  data: PreviewData,
  workspaceId: string,
): readonly LauncherItem[] => [
  ...projectItemsOf(data, workspaceId),
  ...looseSessionItemsOf(data, workspaceId),
  ...projectSessionItemsOf(data, workspaceId),
  ...agentSessionItemsOf(data, workspaceId),
  ...agentItemsOf(data, workspaceId),
  ...routineItemsOf(data, workspaceId),
  ...pageItemsOf(workspaceId),
  ...actionItemsOf(data, workspaceId),
];

/** The New Session picker's items: each Project, opening an empty Session in it. */
export const projectPickItemsOf = (
  data: PreviewData,
  workspaceId: string,
): readonly LauncherItem[] => [
  item({
    id: "pick:no-project",
    keywords: ["none", "scratch", "loose"],
    kind: "project",
    subtitle: "A scratch Session",
    target: go({ kind: "new-loose", workspaceId }),
    title: "No Project",
  }),
  ...data.projects.map((project) =>
    item({
      id: `pick:${project.id}`,
      kind: "project",
      target: go({ kind: "new-session", projectId: project.id, workspaceId }),
      title: project.name,
    }),
  ),
];
