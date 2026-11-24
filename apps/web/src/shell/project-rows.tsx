"use client";

import {
  cn,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  statusDotVariants,
} from "@vllnt/ui";
import { ChevronRight } from "lucide-react";
import Link from "next/link";

import {
  SESSIONS_SHOWN,
  type SidebarProject,
  type SidebarSession,
  visibleSessions,
} from "../navigation";

import { FOCUS, ROW } from "./row-styles";

/** The mark in a nested row's kind slot: a Session is `$` today; a board thread gets its own later. */
const SESSION_MARK = "$";

const SessionRow = ({
  onNavigate,
  session,
}: {
  readonly onNavigate: () => void;
  readonly session: SidebarSession;
}) => (
  <li>
    <Link
      className={cn(ROW, FOCUS, "gap-2 pl-7 pr-2")}
      href={session.href}
      onClick={onNavigate}
      title={session.title}
    >
      <span
        aria-hidden="true"
        className="w-2 shrink-0 text-center"
        data-kind="session"
      >
        {SESSION_MARK}
      </span>
      <span className="min-w-0 flex-1 truncate">{session.title}</span>
      <span
        aria-hidden="true"
        className={statusDotVariants({ tone: session.tone })}
      />
      <span className="sr-only">{session.state}</span>
    </Link>
  </li>
);

/** The row of a Project: a chevron that folds its Sessions, and the link that opens it. */
const ProjectHeader = ({
  onNavigate,
  project,
}: {
  readonly onNavigate: () => void;
  readonly project: SidebarProject;
}) => (
  <div
    className={cn(
      ROW,
      "gap-1 pr-2",
      project.current && "bg-accent text-foreground",
    )}
  >
    <CollapsibleTrigger
      aria-label={`Sessions of ${project.slug}`}
      className={cn(
        "group flex size-6 shrink-0 items-center justify-center rounded-md",
        FOCUS,
      )}
    >
      <ChevronRight
        aria-hidden="true"
        className="size-3 transition-transform group-data-[state=open]:rotate-90"
      />
    </CollapsibleTrigger>
    <Link
      aria-current={project.current ? "true" : undefined}
      className={cn(
        "flex min-w-0 flex-1 items-center gap-1 rounded-md py-1",
        FOCUS,
      )}
      href={project.href}
      onClick={onNavigate}
      title={project.slug}
    >
      <span aria-hidden="true">#</span>
      <span className="truncate">{project.slug}</span>
    </Link>
  </div>
);

/** The Sessions of a Project, one line each, then "N more…" (or "fewer") past the first five. */
const SessionList = ({
  expanded,
  onExpand,
  onNavigate,
  project,
}: {
  readonly expanded: boolean;
  readonly onExpand: () => void;
  readonly onNavigate: () => void;
  readonly project: SidebarProject;
}) => {
  const { hidden, shown } = visibleSessions(project.sessions, expanded);
  return (
    <ul aria-label={`Sessions of ${project.slug}`}>
      {shown.map((session) => (
        <SessionRow
          key={session.id}
          onNavigate={onNavigate}
          session={session}
        />
      ))}
      {project.sessions.length === 0 ? (
        <li className="py-1 pl-7 pr-2 text-muted-foreground">No Sessions</li>
      ) : null}
      {project.sessions.length > SESSIONS_SHOWN ? (
        <li>
          <button
            aria-expanded={expanded}
            className={cn(ROW, FOCUS, "w-full py-1 pl-7 pr-2 text-left")}
            onClick={onExpand}
            type="button"
          >
            {expanded ? "fewer" : `${String(hidden)} more…`}
          </button>
        </li>
      ) : null}
    </ul>
  );
};

/** One Project: its row, highlighted for the active Project, and its Sessions under it. */
export const ProjectRows = ({
  collapsed,
  expanded,
  onExpand,
  onNavigate,
  onToggle,
  project,
}: {
  readonly collapsed: boolean;
  readonly expanded: boolean;
  readonly onExpand: () => void;
  readonly onNavigate: () => void;
  readonly onToggle: () => void;
  readonly project: SidebarProject;
}) => (
  <li>
    <Collapsible onOpenChange={onToggle} open={!collapsed}>
      <ProjectHeader onNavigate={onNavigate} project={project} />
      <CollapsibleContent>
        <SessionList
          expanded={expanded}
          onExpand={onExpand}
          onNavigate={onNavigate}
          project={project}
        />
      </CollapsibleContent>
    </Collapsible>
  </li>
);
