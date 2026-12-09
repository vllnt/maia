import { Option, Schema } from "effect";

import type {
  AgentRow,
  AgentState,
  AvatarTone,
  Project,
  SessionStatus,
  Workspace,
} from "..";
import { waitsOnYou } from "..";

/** Up to two initials for a Workspace tile: the first letters of its first two words. */
export const initialsOf = (name: string): string => {
  const words = name
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== "");
  const initials = words
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("");
  return initials === "" ? "?" : initials;
};

/**
 * What waits on the person in the Workspaces they are not looking at, so the
 * switcher shows that attention without a switch.
 */
export const elsewhereNeedingYouOf = (
  workspaces: readonly Workspace[],
  currentId: string,
): number =>
  workspaces
    .filter(({ id }) => id !== currentId)
    .reduce((sum, { needsYou = 0 }) => sum + needsYou, 0);

/**
 * A place the rail leads to. The organisation pages (Inbox, Goals, Agents,
 * Routines) and Settings open in the centre; a Project opens its chat; an
 * Agent opens its chat; a Workspace switches the whole frame.
 */
export type RailTarget =
  | { readonly agentId: string; readonly kind: "agent" }
  | { readonly kind: "agents" }
  | { readonly kind: "assistant" }
  | { readonly kind: "goals" }
  | { readonly kind: "inbox" }
  | {
      readonly kind: "project";
      readonly projectId: string;
      /** A Session row under the Project; absent for the Project's own row. */
      readonly sessionId?: string;
    }
  | { readonly kind: "routines" }
  | { readonly kind: "settings" }
  | { readonly kind: "workspace"; readonly workspaceId: string };

/** Whether `target` is the page the centre shows: a Project's row on each of its pages, a Session's row on its own. */
export const isActiveTarget = (
  active: RailTarget | undefined,
  target: RailTarget,
): boolean => {
  if (active?.kind !== target.kind) return false;
  if (active.kind === "project" && target.kind === "project")
    return (
      active.projectId === target.projectId &&
      (target.sessionId === undefined || target.sessionId === active.sessionId)
    );
  if (active.kind === "agent" && target.kind === "agent")
    return active.agentId === target.agentId;
  if (active.kind === "workspace" && target.kind === "workspace")
    return active.workspaceId === target.workspaceId;
  return true;
};

/** A list longer than this gets a filter field. */
export const PROJECT_FILTER_FROM = 12;

/** The Projects whose name holds `query`, ignoring case and outer spaces. */
export const filterProjects = (
  projects: readonly Project[],
  query: string,
): readonly Project[] => {
  const needle = query.trim().toLocaleLowerCase();
  return needle === ""
    ? projects
    : projects.filter(({ name }) => name.toLocaleLowerCase().includes(needle));
};

/** What sits at the right end of a Project row. */
export type ProjectMark =
  | { readonly count: number; readonly kind: "badge" }
  | { readonly kind: "none" }
  | { readonly kind: "unread" };

/**
 * A Project row's mark: the count of its Sessions that wait on the person
 * (`waitsOnYou`, the NEEDS YOU group), plus its quiet unread count; else a
 * blue dot while its manager Session has news the person has not read.
 */
export const projectMarkOf = (project: Project): ProjectMark => {
  const count = project.unread + project.sessions.filter(waitsOnYou).length;
  if (count > 0) return { count, kind: "badge" };
  return project.managerUnread === true ? { kind: "unread" } : { kind: "none" };
};

/** The count of Agents waiting on the person. */
export const agentsNeedingYouOf = (agents: readonly AgentRow[]): number =>
  agents.filter(({ state }) => state === "needs-you").length;

/** The avatar and live state an Agent row shows, with the defaults for absent fields. */
export const agentFaceOf = (
  agent: AgentRow,
): {
  readonly initial: string;
  readonly state: AgentState;
  readonly tone: AvatarTone;
} => ({
  initial: agent.avatar?.initial ?? agent.name.trim().charAt(0).toUpperCase(),
  state: agent.state ?? "idle",
  tone: agent.avatar?.tone ?? 1,
});

/**
 * The rail row a key moves the focus to, from row `current` of `count`, or
 * `undefined` when the key does not move it. The arrows stop at the ends;
 * Home and End jump to them.
 */
export const nextRailIndex = (
  count: number,
  current: number,
  key: string,
): number | undefined => {
  if (count === 0) return undefined;
  switch (key) {
    case "ArrowDown":
      return Math.min(current + 1, count - 1);
    case "ArrowUp":
      return Math.max(current - 1, 0);
    case "End":
      return count - 1;
    case "Home":
      return 0;
    default:
      return undefined;
  }
};

/** The mark a Session row shows in place of its age; `age` shows the age. */
export type RailMark = "age" | "alert" | "question" | "unread";

export const railMarkOf = (status: SessionStatus): RailMark => {
  switch (status) {
    case "failed":
      return "alert";

    case "needs-you":
      return "question";

    case "unread":
      return "unread";

    case "done":
    case "idle":
    case "running":
      return "age";
  }
};

/** Where an Agent row under a Project sits: the default Agent, the Project's own, or a linked Workspace Agent. */
export type AgentRowKind = "default" | "project" | "workspace";

export type ProjectAgentRow = {
  readonly agent: AgentRow;
  readonly kind: AgentRowKind;
};

const agentRowKindOf = (
  agent: AgentRow,
  projectId: string,
): AgentRowKind | undefined => {
  if (agent.isDefault === true) return "default";
  if (agent.scope.kind === "project")
    return agent.scope.projectId === projectId ? "project" : undefined;
  return agent.scope.projectIds.includes(projectId) ? "workspace" : undefined;
};

const AGENT_ROW_ORDER: readonly AgentRowKind[] = [
  "default",
  "project",
  "workspace",
];

/**
 * The Agents a Project lists under its rail row: its default Agent (its
 * manager, the Project chat) first and once, then its own Agents, then the
 * Workspace Agents linked to it. The rail skips an Agent of another Project
 * and a Workspace Agent linked elsewhere; each Agent lists once.
 */
export const projectAgentRowsOf = (
  project: Project,
): readonly ProjectAgentRow[] => {
  const rows = (project.agents ?? []).reduce<readonly ProjectAgentRow[]>(
    (kept, agent) => {
      const kind = agentRowKindOf(agent, project.id);
      if (kind === undefined || kept.some((row) => row.agent.id === agent.id))
        return kept;
      if (kind === "default" && kept.some((row) => row.kind === "default"))
        return kept;
      return [...kept, { agent, kind }];
    },
    [],
  );
  return AGENT_ROW_ORDER.flatMap((kind) =>
    rows.filter((row) => row.kind === kind),
  );
};

/** Where an Agent row leads: the default Agent opens the Project chat, the others their own chat. */
export const agentRowTargetOf = (
  projectId: string,
  row: ProjectAgentRow,
): RailTarget =>
  row.kind === "default"
    ? { kind: "project", projectId }
    : { agentId: row.agent.id, kind: "agent" };

/** The count of Agents a Project lists before "Show all". */
export const AGENTS_SHOWN = 5;

/** The count of active Sessions a Project lists before "All". */
export const SESSIONS_SHOWN = 7;

/**
 * The rows a Project shows while folded: the first `limit` (its Agents by
 * default), plus the open row when it sits further down, so the highlight
 * never hides. `hidden` counts the rest; `showAll` lists every row.
 */
export const shownAgentRowsOf = <TRow>(
  rows: readonly TRow[],
  {
    isActive,
    limit = AGENTS_SHOWN,
    showAll,
  }: {
    readonly isActive: (row: TRow) => boolean;
    readonly limit?: number;
    readonly showAll: boolean;
  },
): { readonly hidden: number; readonly shown: readonly TRow[] } => {
  if (showAll || rows.length <= limit) return { hidden: 0, shown: rows };
  const shown = rows.filter((row, index) => index < limit || isActive(row));
  return { hidden: rows.length - shown.length, shown };
};

/**
 * The person's own open-or-closed choices per Project, by Project id. A
 * Project without a choice shows its Agents while active.
 */
export type ExpandChoices = Readonly<Record<string, boolean>>;

/** The browser key of the choices (per viewer UI state, not data). */
export const EXPAND_STORAGE_KEY = "maia.preview.rail.expanded";

/** The Project the rail's active target sits in, if any. */
export const activeProjectIdOf = (active?: RailTarget): string | undefined =>
  active?.kind === "project" ? active.projectId : undefined;

/** Whether a Project shows its Agents: the person's choice, else open when active. */
export const isProjectExpanded = (
  choices: ExpandChoices,
  projectId: string,
  activeProjectId?: string,
): boolean => choices[projectId] ?? projectId === activeProjectId;

/** The choices with one Project opened or closed. */
export const withProjectExpanded = (
  choices: ExpandChoices,
  projectId: string,
  expanded: boolean,
): ExpandChoices => ({ ...choices, [projectId]: expanded });

const JSON_TEXT = Schema.fromJsonString(Schema.Unknown);
const decodeJson = Schema.decodeUnknownOption(JSON_TEXT);
const encodeJson = Schema.encodeSync(JSON_TEXT);

const choicesFrom = (value: unknown): ExpandChoices =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
        ),
      )
    : {};

/** The choices a stored string holds; junk or nothing reads as none. */
export const decodeExpandChoices = (raw: string | undefined): ExpandChoices =>
  raw === undefined
    ? {}
    : Option.match(decodeJson(raw), {
        onNone: () => ({}),
        onSome: choicesFrom,
      });

export const encodeExpandChoices = (choices: ExpandChoices): string =>
  encodeJson(choices);

/** What an arrow key does on a tree row (the WAI-ARIA tree pattern). */
export type TreeKeyAction = "collapse" | "expand" | "first-child" | "parent";

/**
 * Right opens a closed Project, then steps into its first Agent; Left closes
 * an open Project, or steps from an Agent back to its Project. Up and Down
 * stay with `nextRailIndex`.
 */
export const treeKeyActionOf = (
  key: string,
  row:
    { readonly expanded: boolean; readonly level: 1 } | { readonly level: 2 },
): TreeKeyAction | undefined => {
  if (key === "ArrowRight") {
    if (row.level === 2) return undefined;
    return row.expanded ? "first-child" : "expand";
  }
  if (key !== "ArrowLeft") return undefined;
  if (row.level === 2) return "parent";
  return row.expanded ? "collapse" : undefined;
};
