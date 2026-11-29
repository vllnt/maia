"use client";

import { type ReactNode, useState } from "react";

import { cn } from "@vllnt/ui";

import { ActionButton } from "../settings";

import { NewRoutineSheet, type RoutineCreating } from "./create";
import { META, RoutineList, RunHistory } from "./list";
import type { RoutineEntry, RoutineStateFilter, RoutineTab } from "./model";
import {
  emptyStateOf,
  listedOf,
  openingStateOf,
  stateCountsOf,
  stateFilterOf,
} from "./rules";
import { useRoutineBoard } from "./store";

import type { AgentRow } from "..";

export type RoutinesPageProps = {
  /** Every Agent of the Workspace, for each Routine's Agent chip. */
  readonly agents: readonly AgentRow[];
  /** The New Routine form; absent shows no New Routine. */
  readonly creating?: RoutineCreating;
  /** The shell's buttons for the start of the header (the rail drawer's opener below `md`). */
  readonly headerStart?: ReactNode;
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  /** Each Routine's name links to its page in this Workspace. */
  readonly workspaceId?: string;
};

/** The value of "All Projects" in the Project filter. */
const ALL_PROJECTS = "";

/** The Projects the filter narrows to: every Project's Routines, or one Project's. */
type Narrowing = {
  /** Picks a Project (none for every Project). */
  readonly onProject: (projectId?: string) => void;
  /** The Project picked; absent lists every Project's Routines. */
  readonly projectId?: string;
};

/** The Project filter: every Project, or one; the list narrows in place. */
const ProjectFilter = ({
  onProject,
  projectId,
  projects,
}: Narrowing & Pick<RoutinesPageProps, "projects">) => (
  <select
    aria-label="Project"
    className="h-8 min-w-0 max-w-full rounded-[0.5rem] border border-[oklch(var(--shell-divider))] bg-transparent px-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-primary))] outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]"
    onChange={(event) => {
      const picked = event.target.value;
      onProject(picked === ALL_PROJECTS ? undefined : picked);
    }}
    value={projectId ?? ALL_PROJECTS}
  >
    <option value={ALL_PROJECTS}>All Projects</option>
    {projects.map((project) => (
      <option key={project.id} value={project.id}>
        {project.name}
      </option>
    ))}
  </select>
);

const SEGMENT =
  "inline-flex h-7 items-center gap-x-1.5 rounded-[0.4375rem] px-2.5 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))] outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]";
const SEGMENT_ON =
  "bg-[oklch(var(--shell-bubble-bg))] text-[oklch(var(--shell-text-primary))]";

const Segments = <T extends string>({
  label,
  onChange,
  options,
  value,
}: {
  readonly label: string;
  readonly onChange: (value: T) => void;
  readonly options: readonly {
    readonly count?: number;
    readonly label: string;
    readonly value: T;
  }[];
  readonly value: T;
}) => (
  <div
    aria-label={label}
    className="flex gap-1 rounded-[0.5rem] border border-[oklch(var(--shell-divider))] p-0.5"
    role="radiogroup"
  >
    {options.map((option) => (
      <button
        aria-checked={value === option.value}
        className={cn(SEGMENT, value === option.value && SEGMENT_ON)}
        key={option.value}
        onClick={() => {
          onChange(option.value);
        }}
        role="radio"
        type="button"
      >
        {option.label}
        {option.count === undefined ? null : (
          <span className="tabular-nums text-[oklch(var(--shell-text-muted))]">
            {option.count}
          </span>
        )}
      </button>
    ))}
  </div>
);

/**
 * The Routines of one filter, or, when empty while the other filter
 * has some, a line that says so and shows the other filter.
 */
const Scheduled = ({
  onNew,
  onShow,
  routines,
  state,
  ...names
}: Omit<RoutinesPageProps, "creating" | "headerStart"> & {
  readonly onNew?: () => void;
  readonly onShow: (state: RoutineStateFilter) => void;
  /** Every Routine the page lists: the Workspace's, or the picked Project's. */
  readonly routines: readonly RoutineEntry[];
  readonly state: RoutineStateFilter;
}) => {
  const text = emptyStateOf(stateCountsOf(routines), state);
  return text === undefined ? (
    <RoutineList
      {...names}
      {...(onNew === undefined ? {} : { onNew })}
      routines={routines.filter((routine) => stateFilterOf(routine) === state)}
    />
  ) : (
    <p className={cn(META, "py-6 text-center")}>
      {text.text}.{" "}
      <button
        className="underline underline-offset-2 hover:text-[oklch(var(--shell-text-primary))]"
        onClick={() => {
          onShow(text.other);
        }}
        type="button"
      >
        Show {text.other}
      </button>
    </p>
  );
};

/** What the page lists; a narrow header cuts it off, so it carries its own title. */
const DESCRIPTION =
  "Agents that run on a schedule or an event, in every Project";

/** The page's title, what it lists, and New Routine. */
const Header = ({
  headerStart,
  onNew,
}: {
  readonly headerStart: ReactNode;
  readonly onNew?: () => void;
}) => (
  <header className="flex h-[var(--shell-header-h)] shrink-0 items-center gap-x-2 border-b border-[oklch(var(--shell-divider))] px-3 md:px-[var(--shell-thread-pad-x)]">
    {headerStart}
    <h1
      className="text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]"
      id="routines-title"
    >
      Routines
    </h1>
    <span
      className={cn(META, "hidden flex-1 truncate sm:block")}
      title={DESCRIPTION}
    >
      {DESCRIPTION}
    </span>
    {onNew === undefined ? null : (
      <span className="ml-auto shrink-0">
        <ActionButton onClick={onNew}>New Routine</ActionButton>
      </span>
    )}
  </header>
);

/** The page's filters: Scheduled or Run history, the Project, and Active or Paused. */
const Toolbar = ({
  counts,
  onProject,
  onState,
  onTab,
  projectId,
  projects,
  runs,
  state,
  tab,
}: Narrowing &
  Pick<RoutinesPageProps, "projects"> & {
    readonly counts: ReturnType<typeof listedOf>["counts"];
    readonly onState: (state: RoutineStateFilter) => void;
    readonly onTab: (tab: RoutineTab) => void;
    /** The runs the history holds. */
    readonly runs: number;
    readonly state: RoutineStateFilter;
    readonly tab: RoutineTab;
  }) => (
  <div className="flex flex-wrap items-center gap-2 px-3 pt-3 md:px-[var(--shell-thread-pad-x)]">
    <Segments
      label="View"
      onChange={onTab}
      options={[
        { label: "Scheduled", value: "scheduled" },
        { count: runs, label: "Run history", value: "history" },
      ]}
      value={tab}
    />
    <ProjectFilter
      onProject={onProject}
      projects={projects}
      {...(projectId === undefined ? {} : { projectId })}
    />
    {tab === "scheduled" ? (
      <Segments
        label="State"
        onChange={onState}
        options={[
          { count: counts.active, label: "Active", value: "active" },
          { count: counts.paused, label: "Paused", value: "paused" },
        ]}
        value={state}
      />
    ) : null}
  </div>
);

/** What opens the New Routine form; none when the page cannot create one. */
const openerOf = (creating: RoutineCreating | undefined) =>
  creating === undefined
    ? undefined
    : () => {
        creating.onOpenChange(true);
      };

/**
 * The Workspace's Routines across its Projects: Scheduled (Active and
 * Paused with counts, each Routine's schedule in words with its time zone,
 * its Agent and Project, a switch and Run now) and Run history (status,
 * outcome summary, duration). The Project filter narrows both in place.
 */
export const RoutinesPage = ({
  agents,
  creating,
  headerStart,
  projects,
  workspaceId,
}: RoutinesPageProps) => {
  const { board } = useRoutineBoard();
  const [tab, setTab] = useState<RoutineTab>("scheduled");
  const [chosen, setChosen] = useState<RoutineStateFilter>();
  const [projectId, setProjectId] = useState<string>();
  const { counts, routineIds, routines, runs } = listedOf(board, projectId);
  const state = chosen ?? openingStateOf(counts);
  const onNew = openerOf(creating);
  return (
    <div className="flex h-full min-h-0 flex-col bg-[oklch(var(--shell-canvas))]">
      <Header
        headerStart={headerStart}
        {...(onNew === undefined ? {} : { onNew })}
      />
      {creating === undefined ? null : (
        <NewRoutineSheet
          agents={agents}
          creating={creating}
          projects={projects}
        />
      )}
      <Toolbar
        counts={counts}
        onProject={setProjectId}
        onState={setChosen}
        onTab={setTab}
        projects={projects}
        runs={runs.length}
        state={state}
        tab={tab}
        {...(projectId === undefined ? {} : { projectId })}
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-2 md:px-[var(--shell-thread-pad-x)]">
        {tab === "scheduled" ? (
          <Scheduled
            agents={agents}
            {...(onNew === undefined ? {} : { onNew })}
            onShow={setChosen}
            projects={projects}
            routines={routines}
            state={state}
            {...(workspaceId === undefined ? {} : { workspaceId })}
          />
        ) : (
          <RunHistory {...(projectId === undefined ? {} : { routineIds })} />
        )}
      </div>
    </div>
  );
};
