"use client";

import { type KeyboardEvent, type MouseEvent, useId, useState } from "react";

import { cn, ContextMenu, ContextMenuTrigger } from "@vllnt/ui";
import { ChevronRight, Plus, Search } from "lucide-react";

import { useProjectExpansion, useRailActions } from "./actions";
import {
  AddAgentRow,
  AgentMenu,
  AgentTreeRow,
  ShowAllAgentsRow,
} from "./agent-row";
import { RailItem, type RailNav } from "./item";
import { handleParentKey } from "./keys";
import { InitialAvatar, ProjectMarkView, SessionMark } from "./marks";
import {
  activeProjectIdOf,
  agentRowTargetOf,
  filterProjects,
  isActiveTarget,
  PROJECT_FILTER_FROM,
  type ProjectAgentRow,
  projectAgentRowsOf,
  projectMarkOf,
  railMarkOf,
  type RailTarget,
  SESSIONS_SHOWN,
  shownAgentRowsOf,
  treeKeyActionOf,
} from "./state";
import {
  CAPS,
  LABEL,
  META,
  ROW_NESTED,
  ROW_TALL,
  TEXT_DIM,
  TEXT_STRONG,
} from "./styles";

import type { Project } from "..";

const NEW_BUTTON =
  "inline-flex h-6 w-6 items-center justify-center rounded-md text-[oklch(var(--shell-rail-text-dim))] outline-none hover:bg-[oklch(var(--shell-rail-row-hover))] hover:text-[oklch(var(--shell-rail-text))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] [@media(pointer:coarse)]:size-11";

/** The disclosure chevron at a Project row's right end (18 px, inside the row's right inset). */
const CHEVRON =
  "absolute right-[0.25rem] top-1/2 inline-flex h-[var(--shell-rail-project-icon)] w-[var(--shell-rail-project-icon)] -translate-y-1/2 items-center justify-center rounded-[var(--radius-control)] text-[oklch(var(--shell-rail-text-dim))] outline-none transition-opacity hover:bg-[oklch(var(--shell-rail-row-hover))] hover:text-[oklch(var(--shell-rail-text))]";

/** PROJECTS, its count and the new-Project button (32 px, 44 px on touch; label at x 16). */
const ProjectsHeader = ({
  count,
  onNewProject,
}: {
  /** Absent: the Node's list did not load, so the count shows "—", never 0. */
  readonly count?: number;
  readonly onNewProject?: () => void;
}) => (
  <div className="flex h-[var(--shell-rail-head-h)] items-center [@media(pointer:coarse)]:h-11 pl-[var(--shell-rail-row-pad-l)] pr-[0.3125rem]">
    <h2 className={CAPS} id="rail-projects">
      Projects
    </h2>
    <span className={cn(CAPS, "ml-2 flex-1 tabular-nums")}>{count ?? "—"}</span>
    <button
      aria-label="New Project"
      className={NEW_BUTTON}
      onClick={onNewProject}
      type="button"
    >
      <Plus
        aria-hidden="true"
        className="h-[0.625rem] w-[0.625rem]"
        strokeWidth={1.75}
      />
    </button>
  </div>
);

/** The filter field a long Project list gets above its rows. */
const ProjectFilter = ({
  onChange,
  value,
}: {
  readonly onChange: (value: string) => void;
  readonly value: string;
}) => (
  <label className="mb-1 flex h-[var(--shell-rail-session-h)] items-center gap-x-[var(--shell-rail-icon-gap)] rounded-[var(--shell-rail-row-radius)] bg-[oklch(var(--shell-rail-row-hover))] pl-[var(--shell-rail-row-pad-l)] pr-[var(--shell-rail-row-pad-r)] focus-within:ring-2 focus-within:ring-[oklch(var(--shell-text-primary))]">
    <Search
      aria-hidden="true"
      className="h-3 w-3 shrink-0 text-[oklch(var(--shell-rail-text-dim))]"
      strokeWidth={1.75}
    />
    <span className="sr-only">Filter Projects</span>
    <input
      className="min-w-0 flex-1 bg-transparent text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))] outline-none placeholder:text-[oklch(var(--shell-rail-text-dim))]"
      onChange={(event) => {
        onChange(event.target.value);
      }}
      placeholder="Filter Projects"
      type="search"
      value={value}
    />
  </label>
);

/**
 * Right opens a closed Project, then steps into its first Agent; Left
 * closes an open one. Up, Down, Home and End stay the rail's.
 */
const projectKeyHandler =
  (expanded: boolean, setExpanded: (open: boolean) => void) =>
  (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const action = treeKeyActionOf(event.key, { expanded, level: 1 });
    if (action === undefined) return;
    event.preventDefault();
    if (action === "expand") setExpanded(true);
    if (action === "collapse") setExpanded(false);
    if (action === "first-child")
      event.currentTarget
        .closest("[data-rail-project]")
        ?.querySelector<HTMLElement>("[role='group'] [data-rail-row]")
        ?.focus();
  };

/** The disclosure chevron beside a Project's row: shown on hover, on focus and on the active Project. */
const ProjectChevron = ({
  active,
  expanded,
  onExpandedChange,
}: {
  readonly active: boolean;
  readonly expanded: boolean;
  readonly onExpandedChange: (open: boolean) => void;
}) => (
  <span
    aria-hidden="true"
    className={cn(
      CHEVRON,
      "cursor-pointer",
      active
        ? "opacity-100"
        : "opacity-0 group-focus-within/project:opacity-100 group-hover/project:opacity-100",
    )}
    data-rail-chevron=""
    onClick={() => {
      onExpandedChange(!expanded);
    }}
  >
    <ChevronRight
      aria-hidden="true"
      className={cn("h-3 w-3 transition-transform", expanded && "rotate-90")}
      strokeWidth={1.75}
    />
  </span>
);

/** The Project's own row and, beside it, the chevron a pointer uses to show or hide its Sessions and Agents. */
const ProjectRow = ({
  expanded,
  nav,
  onExpandedChange,
  owns,
  project,
}: {
  readonly expanded: boolean;
  readonly nav: RailNav;
  readonly onExpandedChange: (open: boolean) => void;
  /** The ids of the groups it holds while expanded. */
  readonly owns: string;
  readonly project: Project;
}) => {
  const active = activeProjectIdOf(nav.active) === project.id;
  return (
    <div className="group/project relative">
      <RailItem
        aria-expanded={expanded}
        aria-level={1}
        aria-owns={expanded ? owns : undefined}
        aria-selected={isActiveTarget(nav.active, targetOf(project.id))}
        className={cn(
          ROW_TALL,
          "pr-[calc(var(--shell-rail-row-pad-r)+var(--shell-rail-project-icon))]",
        )}
        data-rail-project-row=""
        nav={nav}
        onKeyDown={projectKeyHandler(expanded, onExpandedChange)}
        role="treeitem"
        target={{ kind: "project", projectId: project.id }}
      >
        <InitialAvatar
          initial={project.avatar.initial}
          tone={project.avatar.tone}
        />
        <span
          className={cn(LABEL, "font-[var(--shell-fw-medium)]", TEXT_STRONG)}
          title={project.name}
        >
          {project.name}
        </span>
        <ProjectMarkView mark={projectMarkOf(project)} />
      </RailItem>
      {/*
       * The chevron is the pointer's way in; the tree takes no button between
       * its rows (ARIA), so it stays out of the accessibility tree and the
       * treeitem carries `aria-expanded` and answers Right and Left.
       */}
      <ProjectChevron
        active={active}
        expanded={expanded}
        onExpandedChange={onExpandedChange}
      />
    </div>
  );
};

const targetOf = (
  projectId: string,
): Extract<RailTarget, { readonly kind: "project" }> => ({
  kind: "project",
  projectId,
});

const activeSessionsOf = (project: Project) =>
  project.sessions.filter(({ archived }) => archived !== true);

/**
 * A Project's first seven active Sessions (the open one kept) as tree rows,
 * then "All", which opens its Home and asks for the panel (on a phone, its
 * sheet).
 */
const ProjectSessions = ({
  id,
  nav,
  project,
}: {
  readonly id: string;
  readonly nav: RailNav;
  readonly project: Project;
}) => {
  const { onShowAll } = useRailActions();
  const { active: here, hrefOf, onNavigate } = nav;
  const active = activeSessionsOf(project);
  const { hidden, shown } = shownAgentRowsOf(active, {
    isActive: (session) =>
      isActiveTarget(here, { ...targetOf(project.id), sessionId: session.id }),
    limit: SESSIONS_SHOWN,
    showAll: false,
  });
  return (
    <ul aria-label={`${project.name} Sessions`} id={id} role="group">
      {shown.map((session) => (
        <li data-rail-session={session.id} key={session.id} role="none">
          <RailItem
            aria-level={2}
            aria-selected={isActiveTarget(here, {
              ...targetOf(project.id),
              sessionId: session.id,
            })}
            className={ROW_NESTED}
            nav={nav}
            onKeyDown={handleParentKey}
            role="treeitem"
            target={{ ...targetOf(project.id), sessionId: session.id }}
            title={session.title}
          >
            <span className={LABEL}>{session.title}</span>
            <SessionMark
              mark={railMarkOf(session.status)}
              unread={session.unread === true}
            />
          </RailItem>
        </li>
      ))}
      {hidden > 0 ? (
        <li role="none">
          <RailItem
            aria-level={2}
            className={cn(ROW_NESTED, TEXT_DIM)}
            nav={
              hrefOf === undefined
                ? { ...(onNavigate === undefined ? {} : { onNavigate }) }
                : { hrefOf: (target) => `${hrefOf(target)}?panel=home` }
            }
            onCurrent={onShowAll}
            onKeyDown={handleParentKey}
            role="treeitem"
            target={targetOf(project.id)}
          >
            <span className={LABEL}>All {active.length} Sessions</span>
          </RailItem>
        </li>
      ) : null}
    </ul>
  );
};

/**
 * One Project in the tree: its 33 px row (avatar, name, needs-you mark and
 * the disclosure chevron, shown on hover, on focus and on the active
 * Project), and when open its active Sessions, then its Agents: the default
 * Agent first, then its own Agents, the linked Workspace Agents and
 * "+ New Agent".
 */
const ProjectNode = ({
  expanded,
  nav,
  onAddAgent,
  onExpandedChange,
  onRenameDone,
  project,
  renamingId,
}: {
  readonly expanded: boolean;
  readonly nav: RailNav;
  readonly onAddAgent: () => void;
  readonly onExpandedChange: (open: boolean) => void;
  readonly onRenameDone: () => void;
  readonly project: Project;
  /** The Agent whose row shows the name field. */
  readonly renamingId?: string;
}) => {
  const groupId = useId();
  const sessionsId = `${groupId}sessions`;
  const hasSessions = activeSessionsOf(project).length > 0;
  const [showAll, setShowAll] = useState(false);
  const rows = projectAgentRowsOf(project);
  const { hidden, shown } = shownAgentRowsOf(rows, {
    isActive: (row) =>
      row.kind !== "default" &&
      isActiveTarget(nav.active, agentRowTargetOf(project.id, row)),
    showAll,
  });
  return (
    <li data-rail-project={project.id} role="none">
      <ProjectRow
        expanded={expanded}
        nav={nav}
        onExpandedChange={onExpandedChange}
        owns={hasSessions ? `${sessionsId} ${groupId}` : groupId}
        project={project}
      />
      {expanded && hasSessions ? (
        <ProjectSessions id={sessionsId} nav={nav} project={project} />
      ) : null}
      {expanded ? (
        <ul aria-label={`${project.name} Agents`} id={groupId} role="group">
          {shown.map((row) => (
            <AgentTreeRow
              key={row.agent.id}
              nav={nav}
              onRenameDone={onRenameDone}
              projectId={project.id}
              renaming={row.agent.id === renamingId}
              row={row}
            />
          ))}
          {hidden > 0 || showAll ? (
            <ShowAllAgentsRow
              onToggle={() => {
                setShowAll(!showAll);
              }}
              showAll={showAll}
              total={rows.length}
            />
          ) : null}
          <AddAgentRow onOpen={onAddAgent} />
        </ul>
      ) : null}
    </li>
  );
};

/**
 * The Agent row a right-click (or the menu key) lands on, read from the row's
 * `data-rail-agent` and its Project's `data-rail-project`; anything else in
 * the tree keeps the browser's own menu.
 */
const menuRowOf = (
  event: MouseEvent<HTMLElement>,
  projects: readonly Project[],
): ProjectAgentRow | undefined => {
  const target = event.target instanceof Element ? event.target : null;
  const agentId =
    target?.closest<HTMLElement>("[data-rail-agent]")?.dataset.railAgent;
  const projectId = target?.closest<HTMLElement>("[data-rail-project]")?.dataset
    .railProject;
  const project = projects.find(({ id }) => id === projectId);
  if (project === undefined || agentId === undefined) return undefined;
  return projectAgentRowsOf(project).find((row) => row.agent.id === agentId);
};

/**
 * The tree itself, under one context menu: a right-click on an Agent row
 * opens that Agent's menu; anywhere else keeps the browser's.
 */
const ProjectTree = ({
  expansion,
  nav,
  projects,
}: {
  readonly expansion: ReturnType<typeof useProjectExpansion>;
  readonly nav: RailNav;
  readonly projects: readonly Project[];
}) => {
  const { onAddAgent } = useRailActions();
  const [menuFor, setMenuFor] = useState<ProjectAgentRow | undefined>();
  const [renamingId, setRenamingId] = useState<string | undefined>();
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <ul
          aria-labelledby="rail-projects"
          onContextMenuCapture={(event) => {
            const picked = menuRowOf(event, projects);
            if (picked === undefined) event.stopPropagation();
            else setMenuFor(picked);
          }}
          role="tree"
        >
          {projects.map((project) => (
            <ProjectNode
              expanded={expansion.isExpanded(project.id)}
              key={project.id}
              nav={nav}
              onAddAgent={() => {
                onAddAgent?.(project.id);
              }}
              onExpandedChange={(open) => {
                expansion.setExpanded(project.id, open);
              }}
              onRenameDone={() => {
                setRenamingId(undefined);
              }}
              project={project}
              {...(renamingId === undefined ? {} : { renamingId })}
            />
          ))}
        </ul>
      </ContextMenuTrigger>
      {menuFor === undefined ? null : (
        <AgentMenu
          agent={menuFor.agent}
          isDefault={menuFor.kind === "default"}
          onRename={() => {
            setRenamingId(menuFor.agent.id);
          }}
        />
      )}
    </ContextMenu>
  );
};

/**
 * PROJECTS as a tree: one 33 px row per Project (avatar, name, the count of
 * Sessions that need the person or failed); a row opens the Project chat and
 * its chevron (or Right and Left) shows or hides its Agents. The active
 * Project starts open; the person's choices persist per browser. Past
 * twelve Projects a filter field narrows the list.
 */
export const ProjectList = ({
  nav,
  onNewProject,
  projects,
}: {
  readonly nav: RailNav;
  readonly onNewProject?: () => void;
  /** Absent: the Node's list did not load; the rail says so, never "0". */
  readonly projects?: readonly Project[];
}) => {
  const [query, setQuery] = useState("");
  const expansion = useProjectExpansion(activeProjectIdOf(nav.active));
  const shown = filterProjects(projects ?? [], query);
  return (
    <section aria-labelledby="rail-projects" className="mt-3">
      <ProjectsHeader
        {...(projects === undefined ? {} : { count: projects.length })}
        onNewProject={onNewProject}
      />
      {projects !== undefined && projects.length > PROJECT_FILTER_FROM ? (
        <ProjectFilter onChange={setQuery} value={query} />
      ) : null}
      <ProjectTree expansion={expansion} nav={nav} projects={shown} />
      {projects === undefined || shown.length === 0 ? (
        <p className={cn(META, "px-[var(--shell-rail-row-pad-l)] py-1")}>
          {projects === undefined
            ? "Couldn't load the Projects."
            : "No Project matches."}
        </p>
      ) : null}
    </section>
  );
};
