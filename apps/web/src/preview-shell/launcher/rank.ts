/**
 * What the Cmd+K launcher lists and in which order: the items built from
 * the view model, and one pure ranking from a query and the recent picks.
 * Groups keep a fixed order so they never jump between keystrokes.
 */

import { agentsOf, type Route } from "../frame";
import { SECTIONS } from "../settings";
import { type CommandId, commandOf, TOOL_IDS } from "../topbar";

import { hasFilters, parseQuery, passes, type SessionFacets } from "./filters";

import type { PreviewData, SessionRow } from "..";

export type LauncherKind =
  "action" | "agent" | "page" | "project" | "routine" | "session";

/** What picking an item does: open a page, or one of the frame's actions. */
export type LauncherTarget =
  /** Runs a command of the table through the frame's command runner. */
  | { readonly command: CommandId; readonly kind: "command" }
  | { readonly kind: "customise" }
  | { readonly kind: "go"; readonly route: Route }
  /** Opens another Node of the host: at the Session when named, else at its first Workspace. */
  | {
      readonly kind: "open-on-node";
      readonly nodeKey: string;
      readonly sessionId?: string;
    }
  | { readonly kind: "pick-project" }
  | { readonly kind: "toggle-theme" };

export type LauncherItem = {
  /** The table command the row answers; its title and keys come from `COMMANDS`. */
  readonly command?: CommandId;
  /** What the typed filters (`s:`, `a:`, `m:`, `p:`) read of a Session; absent on every other item, which a filter hides. */
  readonly facets?: SessionFacets;
  /** Unique across kinds: `project:pantry:home`, `action:new-session`. */
  readonly id: string;
  /** Extra words that find the item: a status line, a schedule. */
  readonly keywords: readonly string[];
  readonly kind: LauncherKind;
  /** Where the words matched in `title`, as UTF-16 offsets the row marks; set on a row the Node's message search found. */
  readonly matches?: readonly {
    readonly end: number;
    readonly start: number;
  }[];
  /** The keys printed on the row, `Mod` included. */
  readonly shortcut: readonly string[];
  /** A quiet second line: the Project of a Session, a Routine's schedule. */
  readonly subtitle?: string;
  readonly target: LauncherTarget;
  readonly title: string;
};

export type LauncherGroupId =
  "best" | "messages" | "nodes" | "recent" | "start" | LauncherKind;

export type LauncherGroup = {
  readonly id: LauncherGroupId;
  readonly items: readonly LauncherItem[];
  readonly label: string;
};

const GROUP_ORDER: readonly LauncherKind[] = [
  "project",
  "session",
  "agent",
  "routine",
  "page",
  "action",
];

export const GROUP_LABELS: Readonly<Record<LauncherGroupId, string>> = {
  action: "Actions",
  agent: "Agents",
  best: "Best match",
  messages: "In messages",
  nodes: "On other Nodes",
  page: "Pages",
  project: "Projects",
  recent: "Recent",
  routine: "Routines",
  session: "Sessions",
  start: "Start",
};

/** The row the empty launcher leads with: New Session, the front door. */
export const FRONT_DOOR_ID = "action:new-session";

/** How long the empty launcher's recent list runs. */
export const RECENT_LIMIT = 5;
/** The row cap of one group. */
export const GROUP_LIMIT = 8;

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
  // The Tools menu's tools; Device waits for its pane.
  ...TOOL_IDS.filter((id) => id !== "tool-device").map((command) =>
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

const normalise = (text: string) => text.toLowerCase().normalize("NFKD");

const WORD_BREAK = /[\s\-_/·]+/u;
const WORD_BREAKS = /[\s\-_/·]+/gu;

/** The letters of `token` appear in `text` in order. */
const inOrder = (token: string, text: string): boolean => {
  if (token === "") return true;
  const at = text.indexOf(token.charAt(0));
  return at !== -1 && inOrder(token.slice(1), text.slice(at + 1));
};

/** Where each of the title's words starts. */
const wordStartsOf = (title: string) => [
  0,
  ...Array.from(
    title.matchAll(WORD_BREAKS),
    (gap) => gap.index + gap[0].length,
  ),
];

/** The letters of `token` appear in order from the start of one of the title's words. */
const isAbbreviation = (token: string, title: string) =>
  wordStartsOf(title).some(
    (start) => title[start] === token[0] && inOrder(token, title.slice(start)),
  );

const tokenScore = (token: string, candidate: LauncherItem): number => {
  const title = normalise(candidate.title);
  if (title.startsWith(token)) return 100;
  if (title.split(WORD_BREAK).some((word) => word.startsWith(token))) return 60;
  if (title.includes(token)) return 30;
  const extra = [candidate.subtitle ?? "", ...candidate.keywords].map(
    normalise,
  );
  if (extra.some((text) => text.includes(token))) return 15;
  return token.length > 1 && isAbbreviation(token, title) ? 5 : 0;
};

/** 0 when a word of the query misses the item; higher means a better match. */
export const scoreItem = (query: string, candidate: LauncherItem) => {
  const scores = normalise(query)
    .split(/\s+/u)
    .filter(Boolean)
    .map((token) => tokenScore(token, candidate));
  return scores.includes(0) ? 0 : scores.reduce((sum, score) => sum + score, 0);
};

/** Puts a pick first in the recent list, without repeats. */
export const pushRecent = (
  recents: readonly string[],
  id: string,
  limit = RECENT_LIMIT * 4,
) => [id, ...recents.filter((recent) => recent !== id)].slice(0, limit);

const grouped = (items: readonly LauncherItem[]): readonly LauncherGroup[] =>
  GROUP_ORDER.map((kind) => ({
    id: kind,
    items: items
      .filter((candidate) => candidate.kind === kind)
      .slice(0, GROUP_LIMIT),
    label: GROUP_LABELS[kind],
  })).filter((group) => group.items.length > 0);

const recencyOf = (recents: readonly string[]) => (id: string) => {
  const index = recents.indexOf(id);
  return index === -1 ? Number.POSITIVE_INFINITY : index;
};

/** A leading group of its own, or none when it has no rows. */
const lead = (
  id: LauncherGroupId,
  items: readonly LauncherItem[],
): readonly LauncherGroup[] =>
  items.length === 0 ? [] : [{ id, items, label: GROUP_LABELS[id] }];

/**
 * The empty launcher: New Session first, then the recent picks, then each
 * group without them.
 */
const browse = (items: readonly LauncherItem[], recents: readonly string[]) => {
  const recency = recencyOf(recents);
  const start = items.filter(({ id }) => id === FRONT_DOOR_ID);
  const recent = items
    .filter(({ id }) => id !== FRONT_DOOR_ID && recents.includes(id))
    .toSorted((a, b) => recency(a.id) - recency(b.id))
    .slice(0, RECENT_LIMIT);
  const shown = new Set([...start, ...recent].map(({ id }) => id));
  return [
    ...lead("start", start),
    ...lead("recent", recent),
    ...grouped(items.filter(({ id }) => !shown.has(id))),
  ];
};

/**
 * The best match leads, out of its group, when the fixed group order would
 * put a weaker match first. The launcher selects the first row, so Enter
 * always picks the best match.
 */
const bestFirst = (
  sorted: readonly LauncherItem[],
): readonly LauncherGroup[] => {
  const groups = grouped(sorted);
  const [best] = sorted;
  if (best === undefined || groups[0]?.items[0] === best) return groups;
  return [...lead("best", [best]), ...grouped(sorted.slice(1))];
};

/**
 * The groups of a plain search. With no query: the recent picks first, then
 * every group in its fixed order. With a query: the items every word
 * matches, best match first inside each group, a recent pick winning a tie,
 * and the best match of all on top.
 */
const searched = (
  items: readonly LauncherItem[],
  query: string,
  recents: readonly string[],
): readonly LauncherGroup[] => {
  if (query.trim() === "") return browse(items, recents);
  const recency = recencyOf(recents);
  const scored = items
    .map((candidate, index) => ({
      candidate,
      index,
      score: scoreItem(query, candidate),
    }))
    .filter(({ score }) => score > 0)
    .toSorted(
      (a, b) =>
        b.score - a.score ||
        recency(a.candidate.id) - recency(b.candidate.id) ||
        a.index - b.index,
    );
  return bestFirst(scored.map(({ candidate }) => candidate));
};

/**
 * The launcher's groups. Typed filters (`s:needs-you`, `a:`, `m:`, `p:`)
 * keep the Sessions that pass them, in their groups' order, and the words
 * left rank those as a plain search does. Without a filter, the plain search
 * runs over everything.
 */
export const rankLauncher = (
  items: readonly LauncherItem[],
  query: string,
  recents: readonly string[],
): readonly LauncherGroup[] => {
  const parsed = parseQuery(query);
  if (!hasFilters(parsed)) return searched(items, query, recents);
  const kept = items.filter(
    ({ facets }) => facets !== undefined && passes(facets, parsed.filters),
  );
  return parsed.text === ""
    ? grouped(kept)
    : searched(kept, parsed.text, recents);
};

/**
 * The row the launcher selects until the person moves: the first row, which
 * is New Session on the empty launcher and the best match of a search.
 */
export const defaultPickOf = (
  groups: readonly LauncherGroup[],
): string | undefined => groups[0]?.items[0]?.id;
