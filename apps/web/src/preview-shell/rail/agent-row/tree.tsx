"use client";

import { type KeyboardEvent, useId, useState } from "react";

import { cn } from "@vllnt/ui";
import { ChevronRight } from "lucide-react";

import type { Project } from "../..";
import { type useProjectExpansion, useRailActions } from "../state";
import { RailItem, type RailNav } from "../state";
import { handleParentKey } from "../state";
import { InitialAvatar, ProjectMarkView, SessionMark } from "../state";
import {
  activeProjectIdOf,
  agentRowTargetOf,
  isActiveTarget,
  projectAgentRowsOf,
  projectMarkOf,
  railMarkOf,
  type RailTarget,
  SESSIONS_SHOWN,
  shownAgentRowsOf,
  treeKeyActionOf,
} from "../state";
import { LABEL, ROW_NESTED, ROW_TALL, TEXT_DIM, TEXT_STRONG } from "../state";

import { AddAgentRow, AgentTreeRow, ShowAllAgentsRow } from "./agent-row";

/** The disclosure chevron at a Project row's right end (18 px, inside the row's right inset). */
const CHEVRON =
  "absolute right-[0.25rem] top-1/2 inline-flex h-[var(--shell-rail-project-icon)] w-[var(--shell-rail-project-icon)] -translate-y-1/2 items-center justify-center rounded-[var(--radius-control)] text-[oklch(var(--shell-rail-text-dim))] outline-none transition-opacity hover:bg-[oklch(var(--shell-rail-row-hover))] hover:text-[oklch(var(--shell-rail-text))]";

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
  project,
}: {
  readonly expanded: boolean;
  readonly nav: RailNav;
  readonly onAddAgent: () => void;
  readonly onExpandedChange: (open: boolean) => void;
  readonly project: Project;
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
              projectId={project.id}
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

export const ProjectTree = ({
  expansion,
  nav,
  projects,
}: {
  readonly expansion: ReturnType<typeof useProjectExpansion>;
  readonly nav: RailNav;
  readonly projects: readonly Project[];
}) => {
  const { onAddAgent } = useRailActions();
  return (
    <ul aria-labelledby="rail-projects" role="tree">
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
          project={project}
        />
      ))}
    </ul>
  );
};
