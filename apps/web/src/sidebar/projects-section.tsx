"use client";

import { useCallback, useMemo, useState } from "react";

import {
  Button,
  cn,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Input,
} from "@vllnt/ui";
import { ChevronRight, ListFilter, Plus } from "lucide-react";
import Link from "next/link";

import { projectSlug } from "../navigation";
import type { Opening } from "../new-session";
import type { ProjectSummary } from "../projects";
import { FOCUS, ROW } from "../rows";
import type { SessionEntry, SessionMark } from "../session-state";
import { treeOf, type TreeProject, type TreeSession } from "../tree";

/** What a mark says, in the glyph a row shows and the words a screen reader reads. */
const MARKS: Readonly<
  Record<
    SessionMark,
    { readonly glyph: string; readonly label: string; readonly tone: string }
  >
> = {
  blocked: { glyph: "!", label: "Blocked", tone: "text-destructive" },
  input: { glyph: "?", label: "Needs your input", tone: "text-warning" },
};

/** A set of ids a person toggles one at a time, such as the folded Projects. */
const NO_PROJECTS: readonly ProjectSummary[] = [];

const useToggled = () => {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const toggle = useCallback((id: string) => {
    setIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  return [ids, toggle] as const;
};

/** One sub-session: a single truncated line, then its mark and its age on the right. */
const SessionRow = ({
  onNavigate,
  session,
}: {
  readonly onNavigate: () => void;
  readonly session: TreeSession;
}) => {
  const mark = session.mark === undefined ? undefined : MARKS[session.mark];
  return (
    <li>
      <Link
        aria-current={session.current ? "page" : undefined}
        className={cn(
          ROW,
          FOCUS,
          "gap-2 pl-7 pr-2",
          session.current && "bg-accent text-foreground",
        )}
        href={session.href}
        onClick={onNavigate}
        title={session.title}
      >
        <span aria-hidden="true" className="w-2 shrink-0" data-slot="kind" />
        <span className="min-w-0 flex-1 truncate">{session.title}</span>
        {mark === undefined ? null : (
          <>
            <span
              aria-hidden="true"
              className={cn(
                "w-3 shrink-0 text-center font-semibold",
                mark.tone,
              )}
              data-mark={session.mark}
            >
              {mark.glyph}
            </span>
            <span className="sr-only">{mark.label}</span>
          </>
        )}
        <span className="w-8 shrink-0 text-right text-[11px] tabular-nums">
          {session.age}
        </span>
      </Link>
    </li>
  );
};

/** The row of a Project: a chevron that folds its Sessions, the link that opens its major Session, and the quiet count of what waits on a person while folded. */
const ProjectHeader = ({
  collapsed,
  onNavigate,
  onNewSession,
  project,
}: {
  readonly collapsed: boolean;
  readonly onNavigate: () => void;
  readonly onNewSession: OpenNewSession;
  readonly project: TreeProject;
}) => {
  const slug = projectSlug(project.name);
  return (
    <div
      className={cn(
        ROW,
        "group/project gap-1 pr-1",
        project.current && "bg-accent text-foreground",
      )}
    >
      <CollapsibleTrigger
        aria-label={`Sessions of ${slug}`}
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
        title={project.name}
      >
        <span aria-hidden="true">#</span>
        <span className="truncate">{slug}</span>
      </Link>
      {collapsed && project.needsYou > 0 ? (
        <span
          className="shrink-0 text-[11px] tabular-nums"
          data-count="needs-you"
        >
          {project.needsYou}
          <span className="sr-only"> need you</span>
        </span>
      ) : null}
      {/* Shown on hover or focus where a pointer hovers, and always on a narrow screen. */}
      <Button
        aria-haspopup="dialog"
        aria-label={`New Session in ${slug}`}
        className="size-6 shrink-0 lg:opacity-0 lg:focus-visible:opacity-100 lg:group-hover/project:opacity-100"
        onClick={(event) => {
          onNewSession({ projectId: project.id, trigger: event.currentTarget });
        }}
        size="icon"
        variant="ghost"
      >
        <Plus aria-hidden="true" className="size-3.5" />
      </Button>
    </div>
  );
};

const ProjectRows = ({
  collapsed,
  onNavigate,
  onNewSession,
  onToggle,
  project,
}: {
  readonly collapsed: boolean;
  readonly onNavigate: () => void;
  readonly onNewSession: OpenNewSession;
  readonly onToggle: () => void;
  readonly project: TreeProject;
}) => (
  <li>
    <Collapsible onOpenChange={onToggle} open={!collapsed}>
      <ProjectHeader
        collapsed={collapsed}
        onNavigate={onNavigate}
        onNewSession={onNewSession}
        project={project}
      />
      <CollapsibleContent>
        {project.sessions.length === 0 ? null : (
          <ul aria-label={`Sessions of ${projectSlug(project.name)}`}>
            {project.sessions.map((session) => (
              <SessionRow
                key={session.id}
                onNavigate={onNavigate}
                session={session}
              />
            ))}
          </ul>
        )}
      </CollapsibleContent>
    </Collapsible>
  </li>
);

/** Opens the New Session dialog from the button pressed, so focus returns to it on close. */
type OpenNewSession = (opening: Opening) => void;

/** The "+" of the PROJECTS header: the New Session dialog, with no Project chosen. */
const NewSession = ({ onOpen }: { readonly onOpen: OpenNewSession }) => (
  <Button
    aria-haspopup="dialog"
    aria-label="New Session"
    className="size-6 shrink-0"
    onClick={(event) => {
      onOpen({ trigger: event.currentTarget });
    }}
    size="icon"
    variant="ghost"
  >
    <Plus aria-hidden="true" className="size-4" />
  </Button>
);

/** The header of the group: its name, the filter toggle and "+". */
const SectionHeader = ({
  filtering,
  onFilter,
  onNewSession,
}: {
  readonly filtering: boolean;
  readonly onFilter: () => void;
  readonly onNewSession: OpenNewSession;
}) => (
  <div className="flex h-7 items-center justify-between pl-1 pr-0">
    <h2
      className="text-[11px] font-normal uppercase tracking-wider text-muted-foreground"
      id="projects-heading"
    >
      Projects
    </h2>
    <div className="flex items-center">
      <Button
        aria-label="Filter projects"
        aria-pressed={filtering}
        className={cn("size-6 shrink-0", filtering && "bg-accent")}
        onClick={onFilter}
        size="icon"
        variant="ghost"
      >
        <ListFilter aria-hidden="true" className="size-3.5" />
      </Button>
      <NewSession onOpen={onNewSession} />
    </div>
  </div>
);

/** The field that filters the Projects by name, in the page. */
const FilterField = ({
  onFilter,
  value,
}: {
  readonly onFilter: (filter: string) => void;
  readonly value: string;
}) => (
  <Input
    aria-label="Filter projects"
    className="mb-1 h-7 rounded-md font-mono text-xs"
    onChange={(event) => {
      onFilter(event.target.value);
    }}
    placeholder="Filter projects"
    type="search"
    value={value}
  />
);

/** The line under an empty list: reading until the Node's first answer, then none listed or none matching. */
const ListNote = ({
  filter,
  read,
  shown,
}: {
  readonly filter: string;
  readonly read: boolean;
  readonly shown: number;
}) => {
  if (!read)
    return (
      <p aria-busy="true" className="px-1 py-1 text-muted-foreground">
        Reading the Projects…
      </p>
    );
  if (shown > 0) return null;
  return (
    <p className="px-1 py-1 text-muted-foreground">
      {filter === "" ? "No Projects" : "No Project matches"}
    </p>
  );
};

/**
 * The PROJECTS group: a quiet header with a filter and "+", then each
 * Project with its sub-sessions and, on hover, its own "+" that opens New
 * Session with that Project chosen. The filter runs in the page over the names
 * the Node listed; it never asks the Node.
 */
export const ProjectsSection = ({
  activeId,
  focusedId,
  now,
  onNavigate,
  onNewSession,
  projects,
  sessions,
}: {
  readonly activeId?: string;
  readonly focusedId?: string;
  readonly now: number;
  readonly onNavigate: () => void;
  readonly onNewSession: OpenNewSession;
  /** The Node's Projects; absent until its first answer, so the group says "Reading the Projects…" and never "No Projects" before it. */
  readonly projects?: readonly ProjectSummary[];
  readonly sessions: ReadonlyMap<string, readonly SessionEntry[]>;
}) => {
  const [filtering, setFiltering] = useState(false);
  const [filter, setFilter] = useState("");
  const [folded, fold] = useToggled();
  const tree = useMemo(
    () =>
      treeOf({
        activeId,
        filter,
        focusedId,
        now,
        projects: projects ?? NO_PROJECTS,
        sessions,
      }),
    [activeId, filter, focusedId, now, projects, sessions],
  );
  const toggleFilter = useCallback(() => {
    setFiltering((on) => !on);
    setFilter("");
  }, []);
  return (
    <section aria-labelledby="projects-heading">
      <SectionHeader
        filtering={filtering}
        onFilter={toggleFilter}
        onNewSession={onNewSession}
      />
      {filtering ? <FilterField onFilter={setFilter} value={filter} /> : null}
      <ul>
        {tree.map((project) => (
          <ProjectRows
            collapsed={folded.has(project.id)}
            key={project.id}
            onNavigate={onNavigate}
            onNewSession={onNewSession}
            onToggle={() => {
              fold(project.id);
            }}
            project={project}
          />
        ))}
      </ul>
      <ListNote
        filter={filter}
        read={projects !== undefined}
        shown={tree.length}
      />
    </section>
  );
};
